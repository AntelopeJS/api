import type { PassThrough } from "node:stream";
import { assert } from "@antelopejs/interface-api-util";
import { MakeParameterDecorator } from "@antelopejs/interface-core/decorators";
import {
  Context,
  Controller,
  Delete,
  Get,
  HTTPResult,
  JSONBody,
  MultiParameter,
  Parameter,
  Post,
  Prefix,
  Put,
  type QueryValue,
  type RequestContext,
  Route,
  SetParameterProvider,
  WebsocketHandler,
  WriteStream,
} from "@antelopejs/interface-api";

type Genre = "novel" | "essay";

interface Author {
  name: string;
  born?: number;
}

interface Book {
  id: string;
  genre: Genre;
  author: Author;
  addedAt: Date;
  sequels: Book[];
}

interface Cycle {
  year: number;
}

interface Session {
  reader: string;
  locale: string | string[] | undefined;
}

const EPOCH = new Date(0);

function bookOf(id: string): Book {
  const author = { name: "Jane Austen", born: 1775 };
  return { id, genre: "novel", author, addedAt: EPOCH, sequels: [] };
}

let isClosed = false;

export function close(): void {
  isClosed = true;
}

/** Answers `false` before its last `return`, so its answer is not always true. */
function isCycle(key: string): boolean {
  for (const digit of key) {
    if (digit < "0" || digit > "9") {
      return false;
    }
  }
  return true;
}

/** Reads the credential without a declared source, as a library guard does. */
const Reader = MakeParameterDecorator(
  (target, key, index, options?: { mustOwn?: boolean }) =>
    SetParameterProvider(target, key, index, (context) => {
      const { authorization } = context.rawRequest.headers;
      const reader = authorization?.replace("Bearer ", "");
      assert(reader, 401, "Sign in first");
      if (options?.mustOwn) {
        assert(reader === "ada", 403, "Owners only");
      }
      const locale = context.rawRequest.headers["x-locale"];
      return { reader, locale } satisfies Session;
    }),
);

/** One function for each genre, called by the genre the client sent. */
const SHELVING = {
  novel: () => ({ shelf: 1 }),
  essay: () => {
    throw new HTTPResult(507, "No shelf for essays");
  },
} satisfies Record<Genre, () => { shelf: number }>;

/** Hands the work down, one closure inside another, as a lock around a write does. */
function locked<T>(work: () => T): T {
  const attempt = () => work();
  const guarded = () => attempt();
  const timed = () => guarded();
  const audited = () => timed();
  return audited();
}

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

function parseRating(body: { stars?: unknown; note?: unknown }) {
  assert(isNumber(body.stars), 400, "Stars must be a number");
  assert(isText(body.note), 422, "A note must be a text");
  return { stars: body.stars, note: body.note };
}

export class ShelfController extends Controller("/shelf") {
  @Get("books")
  list(
    @Parameter("genre", "query") _genre: QueryValue,
    @MultiParameter("author") _authors: string[],
  ) {
    return { total: 1, books: [bookOf("emma")] };
  }

  @Get("books/:id")
  read(@Parameter("id") id: string): Book | HTTPResult {
    return id === "emma" ? bookOf(id) : new HTTPResult(404, { missing: id });
  }

  @Put("books/:bookId")
  replace(
    @Reader({ mustOwn: true }) _session: Session,
    @JSONBody() body: Author,
  ): Author {
    return body;
  }

  @Post("ratings")
  rate(@Reader() _session: Session, @JSONBody() body: unknown) {
    return parseRating(body ?? {});
  }

  @Get("cycles/:key")
  cycle(@Parameter("key") key: string): Cycle {
    assert(isCycle(key), 400, "Not a cycle");
    if (isClosed) {
      throw new HTTPResult(503, "Closed");
    }
    return { year: Number(key) };
  }

  @Post("shelve")
  shelve(@JSONBody() body: { genre: Genre }) {
    return locked(() => SHELVING[body.genre]());
  }

  @Get("search")
  search(@Context() context: RequestContext): string {
    const { searchParams } = context.url;
    const page = searchParams.get("page");
    const filters = [...searchParams.entries()].filter(([name]) =>
      name.startsWith("filter_"),
    );
    return `${page} ${filters.length}`;
  }

  @Get("export")
  export(@WriteStream("text/csv") out: PassThrough) {
    out.end("emma\n");
  }

  @Delete("books/:id")
  remove() {
    return new HTTPResult(204);
  }

  @Put("echo")
  echo(@JSONBody() body: unknown) {
    return body;
  }

  @Get("files/::path")
  file() {}

  @Route("handler", "any", "any-method")
  anyMethod() {}

  @WebsocketHandler("live")
  live() {}
}

type LoanId = string & { readonly __brand: "LoanId" };

interface Loan {
  id: LoanId;
  days: number & { readonly __brand: "Days" };
  onReturn?: () => void;
}

interface Receipt$ {
  total: number;
}

interface Folder {
  name: string;
}

/** What it does with a loan, by a name that is no identifier. */
const LOAN_ACTIONS = {
  renew: () => "renewed",
  "give-back": () => {
    throw new HTTPResult(409, "Already given back");
  },
};

/** A Standard Schema validator that writes itself as `#` where it recurs, as Zod does. */
const FOLDER = {
  "~standard": {
    jsonSchema: {
      input: () => ({
        type: "object",
        properties: {
          name: { type: "string" },
          folders: { type: "array", items: { $ref: "#" } },
        },
      }),
    },
  },
  parse: <T>(value: T): T => value,
};

/** Reads the credential through one nested pattern. */
const Member = MakeParameterDecorator((target, key, index) =>
  SetParameterProvider(
    target,
    key,
    index,
    ({
      rawRequest: {
        headers: { authorization },
      },
    }) => {
      assert(authorization, 401, "Members only");
      return authorization;
    },
  ),
);

export class LoansController extends Controller("/loans") {
  @Post("")
  lend(@JSONBody() body: Loan): Loan {
    return body;
  }

  @Post("ids")
  idOf(@JSONBody() body: Loan): LoanId {
    return body.id;
  }

  @Get("receipt")
  receipt(): Receipt$ {
    return { total: 0 };
  }

  @Post("folders")
  folder(@JSONBody() body: unknown): string {
    FOLDER.parse(body);
    return "kept";
  }

  @Post("actions")
  act(@JSONBody() body: { action: keyof typeof LOAN_ACTIONS }): string {
    return LOAN_ACTIONS[body.action]();
  }

  @Post("notes")
  note(this: LoansController, @JSONBody() body: Folder): string {
    return body.name;
  }

  @Get("locale")
  locale(@Context() context: RequestContext): string {
    const { "x-locale": locale } = context.rawRequest.headers;
    return String(locale);
  }

  @Get("member")
  member(@Member() member: string): string {
    return member;
  }
}

export class BranchesController extends Controller("/branches") {
  @Prefix("any", ":branch")
  open(@Parameter("x-branch-key", "header") key: string | undefined): void {
    assert(key, 403, "No branch key");
  }

  @Prefix("*", "")
  limit(): void {
    if (isClosed) {
      throw new HTTPResult(429, "Too many requests");
    }
  }

  @Get("")
  all(): string {
    return "all";
  }

  @Get(":branch/loans")
  loans(): string {
    return "loans";
  }
}

/** Writes its slashes as the server accepts them and OpenAPI does not. */
export class SlashController extends Controller("slashes/") {
  @Get("/last/")
  last(): string {
    return "last";
  }
}
