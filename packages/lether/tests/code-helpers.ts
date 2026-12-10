import type { CodeDiagnostic, CodeLocation, CodePosition, SemanticProvider } from "../src/code/semantic.js";

/** A small pnpm workspace in TypeScript: an api package that uses a db package. */
export const TS_WORKSPACE: Record<string, string> = {
  "package.json": JSON.stringify({ name: "acme", private: true, packageManager: "pnpm@10.0.0", scripts: { build: "pnpm -r build", test: "pnpm -r test", typecheck: "tsc -b" } }, null, 2),
  "pnpm-workspace.yaml": "packages:\n  - \"packages/*\"\n",
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  ".gitignore": "node_modules\ndist\n",
  ".env": "SECRET=hunter2\n",
  ".github/workflows/ci.yml": "name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - run: pnpm install --frozen-lockfile\n      - run: |\n          pnpm typecheck\n          pnpm test\n",
  "packages/db/package.json": JSON.stringify({ name: "@acme/db", type: "module", main: "./dist/index.js", scripts: { test: "node --test", build: "tsc" } }, null, 2),
  "packages/db/src/index.ts": "export { Database, connect } from \"./database.js\";\nexport type { Row } from \"./database.js\";\n",
  "packages/db/src/database.ts": [
    "/** A row as stored. */",
    "export interface Row { id: string; amount: number }",
    "",
    "export class Database {",
    "  private rows = new Map<string, Row>();",
    "  insert(row: Row): Row {",
    "    this.rows.set(row.id, row);",
    "    return row;",
    "  }",
    "  find(id: string): Row | undefined {",
    "    return this.rows.get(id);",
    "  }",
    "}",
    "",
    "export function connect(url: string): Database {",
    "  return new Database();",
    "}",
    "",
  ].join("\n"),
  "packages/api/package.json": JSON.stringify({ name: "@acme/api", type: "module", bin: { acme: "./dist/cli.js" }, scripts: { test: "node --test", typecheck: "tsc --noEmit", lint: "eslint ." } }, null, 2),
  "packages/api/src/refunds/service.ts": [
    "import { connect, type Database } from \"@acme/db\";",
    "import { validate } from \"../util.js\";",
    "",
    "export class RefundService {",
    "  constructor(private readonly db: Database) {}",
    "",
    "  /** Refund part of a payment. */",
    "  create(id: string, amount: number): { id: string; amount: number } {",
    "    validate(amount);",
    "    return this.db.insert({ id, amount });",
    "  }",
    "}",
    "",
    "export function createRefund(id: string, amount: number) {",
    "  return new RefundService(connect(\"mem://\")).create(id, amount);",
    "}",
    "",
  ].join("\n"),
  "packages/api/src/util.ts": "export function validate(amount: number): void {\n  if (amount <= 0) throw new Error(\"amount\");\n}\n",
  "packages/api/src/routes.ts": [
    "import { createRefund } from \"./refunds/service.js\";",
    "",
    "export function handle(body: { id: string; amount: number }) {",
    "  return createRefund(body.id, body.amount);",
    "}",
    "",
    "export function retry(body: { id: string; amount: number }) {",
    "  const first = createRefund(body.id, body.amount);",
    "  return first ?? createRefund(body.id, body.amount);",
    "}",
    "",
  ].join("\n"),
  "packages/api/src/cli.tsx": "import { handle } from \"./routes.js\";\n\nexport const App = () => <div onClick={() => handle({ id: \"1\", amount: 2 })}>refund</div>;\n",
  "packages/api/src/legacy.js": "const { validate } = require(\"./util.js\");\n\nmodule.exports = function legacy(x) {\n  validate(x);\n};\n\nfunction helper() {}\n",
};

/** A fake language server: answers from a table, records what it was asked. */
export class FakeSemantic implements SemanticProvider {
  readonly asked: string[] = [];
  disposed = false;

  constructor(
    private readonly answers: {
      supports?: (path: string) => boolean;
      definition?: CodeLocation[];
      references?: CodeLocation[];
      hover?: string;
      diagnostics?: CodeDiagnostic[];
      fail?: boolean;
    },
  ) {}

  supports(path: string): boolean {
    return this.answers.supports ? this.answers.supports(path) : /\.tsx?$/.test(path);
  }

  private async answer<T>(op: string, at: string, value: T): Promise<T> {
    this.asked.push(`${op} ${at}`);
    if (this.answers.fail) throw new Error("server crashed");
    return value;
  }

  definition(at: CodePosition): Promise<CodeLocation[]> {
    return this.answer("definition", `${at.path}:${at.line}:${at.column}`, this.answers.definition ?? []);
  }

  references(at: CodePosition): Promise<CodeLocation[]> {
    return this.answer("references", `${at.path}:${at.line}:${at.column}`, this.answers.references ?? []);
  }

  hover(at: CodePosition): Promise<string | undefined> {
    return this.answer("hover", `${at.path}:${at.line}:${at.column}`, this.answers.hover);
  }

  diagnostics(paths: ReadonlyArray<string>): Promise<CodeDiagnostic[]> {
    return this.answer("diagnostics", paths.join(","), (this.answers.diagnostics ?? []).filter((diagnostic) => paths.includes(diagnostic.path)));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
  }
}
