import { assert } from "@antelopejs/interface-api-util";
import {
  Controller,
  Delete,
  Get,
  JSONBody,
  Parameter,
  Post,
  Put,
} from "@antelopejs/interface-api";

import "./library";

export class PlaygroundController extends Controller("/playground") {
  @Get("/hello")
  async hello() {
    return { message: "Hello World" };
  }

  @Post("/echo")
  async echo(@JSONBody() body: unknown) {
    console.log("echo", body);
    return { received: body };
  }

  @Put("/update")
  async update(@JSONBody() body: unknown) {
    console.log("update", body);
    return { updated: body };
  }

  @Delete("/remove")
  async remove() {
    console.log("remove");
    return { message: "Deleted" };
  }

  @Get("/ping")
  async ping(@Parameter("pong", "query") pong: string | true | undefined) {
    assert(pong === "pong", 400, "Pong must be pong");

    return { message: "Pong", pong };
  }
}

interface PlaygroundConfig {
  apiPort?: number;
  apiLocalBaseUrl?: string;
  apiPublicBaseUrl?: string;
}

export function construct(config: PlaygroundConfig): void {
  console.log("playground received api config variables", config);
}

export function destroy(): void {}

export async function start(): Promise<void> {}

export function stop(): void {}
