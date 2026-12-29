import assert from "node:assert";
import type { Server } from "node:http";
import { HTTPResult } from "@antelopejs/interface-api";

import {
  registerHandler,
  type RouteCallback,
  unregisterHandler,
} from "../server";
import { close, startHttpServer, TEST_HOST } from "./http-fixture";

interface ThrownCase {
  location: string;
  thrower: () => never;
  answer: [number, string, string];
}

const CASES: ThrownCase[] = [
  {
    location: "/thrown-object",
    thrower: () => {
      throw { code: 7, detail: [1, null] };
    },
    answer: [500, '{"code":7,"detail":[1,null]}', "application/json"],
  },
  {
    location: "/thrown-object-message",
    thrower: () => {
      throw { message: { field: "name" } };
    },
    answer: [500, '{"field":"name"}', "application/json"],
  },
  {
    location: "/thrown-null-message",
    thrower: () => {
      throw { message: null, code: 3 };
    },
    answer: [500, '{"message":null,"code":3}', "application/json"],
  },
  {
    location: "/thrown-number",
    thrower: () => {
      throw 42;
    },
    answer: [500, "42", "application/json"],
  },
  {
    location: "/thrown-undefined",
    thrower: () => {
      throw undefined;
    },
    answer: [500, "", "text/plain"],
  },
  {
    location: "/thrown-result",
    thrower: () => {
      throw new HTTPResult(409, { conflict: true });
    },
    answer: [409, '{"conflict":true}', "application/json"],
  },
];

async function answer(
  port: number,
  location: string,
): Promise<[number, string, string | null]> {
  const response = await fetch(`http://${TEST_HOST}:${port}${location}`);
  return [
    response.status,
    await response.text(),
    response.headers.get("content-type"),
  ];
}

describe("Server answer to a thrown value", () => {
  let server: Server;
  let port: number;

  before(async () => {
    ({ server, port } = await startHttpServer());
    for (const { location, thrower } of CASES) {
      registerHandler(
        location,
        { mode: "handler", method: "get", location },
        thrower,
      );
    }
  });

  after(async () => {
    for (const { location } of CASES) {
      unregisterHandler(location);
    }
    await close(server);
  });

  it("answers its message as text, or its JSON, with status 500", async () => {
    const answers: Array<[number, string, string | null]> = [];
    for (const { location } of CASES) {
      answers.push(await answer(port, location));
    }

    assert.deepEqual(
      answers,
      CASES.map((thrown) => thrown.answer),
    );
  });
});

describe("Postfix handlers when the main handler throws", () => {
  let server: Server;
  const throwers = {
    "/postfix-after-throw": () => {
      throw new Error("handler failed");
    },
    "/postfix-after-rejection": () =>
      Promise.reject(new Error("handler failed")),
  } satisfies Record<string, RouteCallback>;
  const ran: string[] = [];
  let port: number;

  before(async () => {
    ({ server, port } = await startHttpServer());
    for (const [location, thrower] of Object.entries(throwers)) {
      registerHandler(
        location,
        { mode: "handler", method: "get", location },
        thrower,
      );
      registerHandler(
        `${location}-postfix`,
        { mode: "postfix", method: "get", location },
        ({ response }) => {
          ran.push(location);
          response.addHeader("x-postfix", "1");
        },
      );
    }
  });

  after(async () => {
    for (const location of Object.keys(throwers)) {
      unregisterHandler(location);
      unregisterHandler(`${location}-postfix`);
    }
    await close(server);
  });

  it("skips them and answers 500 without their headers", async () => {
    const answers: Array<[number, string | null]> = [];
    for (const location of Object.keys(throwers)) {
      const response = await fetch(`http://${TEST_HOST}:${port}${location}`);
      await response.text();
      answers.push([response.status, response.headers.get("x-postfix")]);
    }

    assert.deepStrictEqual(
      { answers, ran },
      {
        answers: [
          [500, null],
          [500, null],
        ],
        ran: [],
      },
    );
  });
});
