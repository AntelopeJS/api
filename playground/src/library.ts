import type { PassThrough } from "node:stream";
import { assert } from "@antelopejs/interface-api-util";
import { MakeParameterDecorator } from "@antelopejs/interface-core/decorators";
import {
  Controller,
  Delete,
  Get,
  HTTPResult,
  JSONBody,
  MultiParameter,
  Parameter,
  Post,
  Put,
  type QueryValue,
  SetParameterProvider,
  WebsocketHandler,
  WriteStream,
} from "@antelopejs/interface-api";

type Genre = "novel" | "essay";

interface Author {
  name: string;
  born?: number;
}

interface NewBook {
  title: string;
  genre: Genre;
  authors: Author[];
}

interface Book extends NewBook {
  id: string;
  addedAt: Date;
  sequels: Book[];
}

interface Reader {
  name: string;
  branch: string | null;
}

const OWNER = "ada";

const ADDED_AT = new Date("2026-12-24T09:00:00.000Z");

const WALDEN: Book = {
  id: "walden",
  title: "Walden",
  genre: "essay",
  authors: [{ name: "Henry David Thoreau", born: 1817 }],
  addedAt: ADDED_AT,
  sequels: [],
};

const DUNE: Book = {
  id: "dune",
  title: "Dune",
  genre: "novel",
  authors: [{ name: "Frank Herbert", born: 1920 }],
  addedAt: ADDED_AT,
  sequels: [],
};

const books = new Map([DUNE, WALDEN].map((book) => [book.id, book]));

/** Lets a reader in, and declares nothing of what it reads or answers, as the guards of today. */
const AuthReader = MakeParameterDecorator(
  (target, key, index, options?: { mustOwn?: boolean }) =>
    SetParameterProvider(target, key, index, (context): Reader => {
      const { headers } = context.rawRequest;
      const name = headers.authorization?.replace("Bearer ", "");
      assert(name, 401, "Sign in first");
      if (options?.mustOwn) {
        assert(name === OWNER, 403, "Only the owner removes a book");
      }
      return { name, branch: String(headers["x-branch"] ?? "") || null };
    }),
);

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** Checks the body by hand, so no declared type names its fields. */
function titleOf(body: { title?: unknown }): string {
  assert(isText(body.title), 400, "The title must be a text");
  return body.title;
}

/** One route for each thing the OpenAPI document describes, or leaves out. */
export class LibraryController extends Controller("/library") {
  @Get("books")
  list(
    @Parameter("genre", "query") genre: QueryValue,
    @MultiParameter("author") authors: string[],
  ) {
    const found = [...books.values()].filter(
      (book) =>
        (genre === undefined || book.genre === genre) &&
        (authors.length === 0 ||
          book.authors.some(({ name }) => authors.includes(name))),
    );
    return { total: found.length, books: found };
  }

  @Get("books/:id")
  read(@Parameter("id") id: string): Book | HTTPResult {
    return books.get(id) ?? new HTTPResult(404, { missing: id });
  }

  @Post("books")
  create(@JSONBody() body: NewBook): Book {
    const id = body.title.toLowerCase().replace(/ /g, "-");
    const book = { ...body, id, addedAt: ADDED_AT, sequels: [] };
    books.set(id, book);
    return book;
  }

  @Put("books/:id/title")
  rename(@Parameter("id") id: string, @JSONBody() body: unknown): Book {
    const title = titleOf(body ?? {});
    const book = books.get(id);
    assert(book, 404, "No such book");
    book.title = title;
    return book;
  }

  @Delete("books/:id")
  remove(
    @AuthReader({ mustOwn: true }) _owner: Reader,
    @Parameter("id") id: string,
  ) {
    return new HTTPResult(books.delete(id) ? 204 : 404);
  }

  @Get("export")
  export(@WriteStream("text/csv") out: PassThrough) {
    out.end([...books.values()].map(({ id }) => `${id}\n`).join(""));
  }

  @Get("whoami")
  whoami(@AuthReader() reader: Reader) {
    return reader;
  }

  @Get("files/::path")
  file(@Parameter("path") path: string) {
    return { path };
  }

  @WebsocketHandler("live")
  live() {}
}
