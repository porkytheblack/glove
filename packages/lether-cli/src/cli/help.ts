import type { Subcommand } from "./args.js";

export const MAIN_HELP = `lether: a coding agent for the project in the current directory.

Usage
  lether                         open the terminal interface
  lether "<prompt>"              open the terminal interface and run a first prompt
  lether -p "<prompt>"           run once without a person present, print the result, exit
  echo "<prompt>" | lether -p    the same, with the prompt read from standard input
  lether <command> [...]         sessions, trust, doctor, plugin, mcp, rewind, acp, help

Run options
  -p, --print                    headless: one run, no prompts; progress goes to stderr
      --output-format <f>        text (default) | json | stream-json
      --mode <m>                 plan | default | accept-edits | auto
      --allow <rule>             allow calls matching a rule, e.g. "shell(npm test)" (repeatable)
      --deny <rule>              deny calls matching a rule, e.g. "edit(src/**)" (repeatable)
      --approve-kinds <k,...>    approve calls of these kinds without asking:
                                 read, edit, shell, internal, external, other
  -c, --continue                 continue the latest session of this project
  -r, --resume <id>              continue a session by id (see: lether sessions)
      --no-persist               do not save the session
      --trust                    trust this project's configuration for this run only
      --cwd <dir>                the project directory (default: the current one)
      --provider <id>            the model provider (or LETHER_PROVIDER)
      --model <name>             the model, or <provider>/<model> (or LETHER_MODEL)
      --no-semantic              no language servers or TypeScript service
      --no-watch                 do not watch the checkout for outside changes
      --max-turns <n>            at most n model calls per turn (1-1000); a turn that
                                 reaches it ends with a note saying so
      --max-output-tokens <n>    build the model adapters with this output-token cap and
                                 tell Lether the same limit (or "maxOutputTokens" in
                                 settings); a turn whose reply is cut off at it says so
      --vision, --no-vision      the model takes images (or "vision" in settings; default
                                 off): read then shows it PNG, JPEG, GIF and WebP files,
                                 such as screenshots; without it, read describes them only
  -q, --quiet                    no progress on stderr (text output)
  -h, --help                     this help; lether help <command> for a command
  -v, --version                  versions of lether and its parts

Headless runs
  Nobody is present to approve anything, so a call the permission policy would
  ask about is denied at once; stderr (or "denied" in json) names the rule that
  would allow it, and the agent is told that nobody was present and which flag
  would allow it. Widen what may run with --mode, --allow or --approve-kinds.
  Reads inside the project need no rule, read-only commands included (ls, cat,
  grep, find, git status, git log), also with 2>&1 or a trailing | head or | wc.
  A question the agent asks gets no answer.
  An untrusted project's hooks, MCP servers, tools, allow rules and env do not
  run or apply; a note on stderr says what was withheld. Trust it with
  "lether trust grant", or for one run with --trust.

Output
  text         the reply, then the host's verification report, on stdout
  json         one object: result, complete, rounds, problems, report, questions,
               sessionId, usage per thread, durationMs, calls, model
  stream-json  every session event as one JSON line, then one line of type "result"

Model
  --provider/--model, else LETHER_PROVIDER/LETHER_MODEL, else "models.lead" in
  settings ("<provider>/<model>"). Other roles in "models" are "<provider>/<model>"
  or a short name mapped by LETHER_MODEL_<NAME>. Nothing is picked otherwise.

Exit codes
  0    the run finished and the completion gate was satisfied
  1    the gate was not satisfied (the work is not verified), or the turn failed
  2    usage error or missing configuration (no model, unknown option)
  130  interrupted (SIGINT); the run was stopped and the session saved
  141  standard output was closed (a reader such as head went away); the run was
       stopped and the session saved
`;

const COMMAND_HELP: Record<Subcommand, string> = {
  sessions: `Usage
  lether sessions [--all] [--limit <n>] [--json]   saved sessions of this project, newest first
  lether sessions show <id> [--json]               one session: tasks, checkpoints, usage, conversation

  --all    sessions of every checkout of this repository, not just this directory
`,
  trust: `Usage
  lether trust [status] [--json]   what this project wants to run, and whether it is trusted
  lether trust grant               trust the project's configuration as it is now
  lether trust revoke              forget the trust; nothing the project names runs again

An untrusted project's hooks, MCP servers, .lether/tools, skill and command shell lines,
allow rules, wider mode and env are withheld. Any change to them asks again.
`,
  doctor: `Usage
  lether doctor [--provider <id>] [--model <name>] [--no-semantic]

Builds the session as a run would (without prompting the model) and prints what was
loaded, from where, and what was not, with the model configuration and versions.
Exits 1 when it found problems.
`,
  plugin: `Usage
  lether plugin list [--json]
  lether plugin install <dir|git-url> [--ref <ref>] [--force] [--no-enable]
  lether plugin install <name> --marketplace <marketplace.json> [--force] [--no-enable]
  lether plugin uninstall <name>
  lether plugin enable <name>
  lether plugin disable <name>
  lether plugin doctor [--json]   what each plugin contributes and what was ignored
`,
  mcp: `Usage
  lether mcp list [--json]               servers, where each is defined, approval, cached tools
  lether mcp status [<server>] [--timeout <ms>] [--json]
                                         without a server: the list; with one: connect now and list its tools
  lether mcp login <server> [--no-browser] [--port <n>]
                                         sign in to an HTTP server with OAuth (opens a browser)
  lether mcp logout <server>             forget the server's stored tokens
`,
  rewind: `Usage
  lether rewind [--session <id>] [--list] [--json]       checkpoints of a session (default: the latest)
  lether rewind [--session <id>] --to <C#> [--dry-run]   put the files back as they were at a checkpoint

The conversation is not changed; only files in the checkout are.
`,
  acp: `Usage
  lether acp [--max-turns <n>] [--max-output-tokens <n>] [--vision | --no-vision]
                                 serve the Agent Client Protocol on standard input and output

  --max-turns <n>          at most n model calls per prompt turn (1-1000); a turn that
                           reaches it ends with stop reason max_turn_requests
  --max-output-tokens <n>  build the model adapters with this output-token cap and tell
                           Lether the same limit; a turn whose reply is cut off at it
                           ends with stop reason max_tokens
  --vision, --no-vision    the model takes images (or "vision" in settings; default off):
                           read then shows it the images it reads

For editors that speak ACP: configure the editor to start this command. The
model comes from LETHER_MODEL ("<provider>/<model>") or the first provider
whose API key is set. Nothing but protocol messages is written to stdout.
`,
  help: `Usage
  lether help [<command>]
`,
};

export function commandHelp(command: Subcommand): string {
  return COMMAND_HELP[command];
}
