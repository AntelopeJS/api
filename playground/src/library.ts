import type { PassThrough } from "node:stream";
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

const ADDED_AT = new Date("2026-12-24T09:00:00.000Z");

const books = new Map<string, Book>(
  [
    {
      id: "dune",
      title: "Dune",
      genre: "novel" as const,
      authors: [{ name: "Frank Herbert", born: 1920 }],
      addedAt: ADDED_AT,
      sequels: [
        {
          id: "messiah",
          title: "Dune Messiah",
          genre: "novel" as const,
          authors: [{ name: "Frank Herbert" }],
          addedAt: ADDED_AT,
          sequels: [],
        },
      ],
    },
    {
      id: "walden",
      title: "Walden",
      genre: "essay" as const,
      authors: [{ name: "Henry David Thoreau", born: 1817 }],
      addedAt: ADDED_AT,
      sequels: [],
    },
  ].map((book) => [book.id, book]),
);

/** Reads `x-reader` and declares it, so the OpenAPI document has it. */
const Reader = MakeParameterDecorator((target, key, index) =>
  SetParameterProvider(
    target,
    key,
    index,
    (context) => context.rawRequest.headers["x-reader"],
    { in: "header", name: "x-reader" },
  ),
);

/** Reads `x-branch` and declares nothing, as the custom decorators of today. */
const Branch = MakeParameterDecorator((target, key, index) =>
  SetParameterProvider(
    target,
    key,
    index,
    (context) => context.rawRequest.headers["x-branch"],
  ),
);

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
    return books.get(id) ?? new HTTPResult(404, { error: `No book ${id}` });
  }

  @Post("books")
  create(@JSONBody() body: NewBook): Book {
    const id = body.title.toLowerCase().replace(/ /g, "-");
    const book = { ...body, id, addedAt: ADDED_AT, sequels: [] };
    books.set(id, book);
    return book;
  }

  @Put("books/:bookId/title")
  rename(
    @Parameter("bookId") id: string,
    @JSONBody() body: { title: string },
  ): Book | HTTPResult {
    const book = books.get(id);
    if (!book) {
      return new HTTPResult(404, { error: `No book ${id}` });
    }
    book.title = body.title;
    return book;
  }

  @Delete("books/:id")
  remove(@Parameter("id") id: string) {
    return new HTTPResult(books.delete(id) ? 204 : 404);
  }

  @Get("export")
  export(@WriteStream("text/csv") out: PassThrough) {
    out.end([...books.values()].map(({ id }) => `${id}\n`).join(""));
  }

  @Get("whoami")
  whoami(
    @Parameter("authorization", "header") authorization: string | undefined,
    @Reader() reader: string | undefined,
  ) {
    return { authorization: authorization ?? null, reader: reader ?? null };
  }

  @Get("branch")
  branch(@Branch() branch: string | undefined) {
    return { branch: branch ?? null };
  }

  @Get("shelves/:name")
  shelf(@Parameter("name") name: string) {
    return { name };
  }

  @Get("files/::path")
  file(@Parameter("path") path: string) {
    return { path };
  }

  @WebsocketHandler("live")
  live() {}
}
