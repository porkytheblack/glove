// What the page itself says. The words of a terminal are the agent's.

/** `{name}` in a text is filled in. */
export const WORDS = {
  asks: "{agent} asks",
  asks_for: "{agent}, {person}'s agent, asks",
  somebodys_agent: "{person}'s agent",
  an_agent: "An agent",

  open_until: "Open until {time}",
  expired: "Nobody answered in time. This closed on {time}.",
  cancelled: "This was closed. It needs no answer.",
  answered: "Answered {time}",
  answered_by: "{person}, {time}",
  running: "Working on it",
  done: "Done",
  failed: "It didn't work",
  unknown: "It isn't certain that this went through",

  read_at: "Read at {site}",
  read_on: "Read at {site} on {time}",
  optional: "optional",
  choose: "Choose",
  secret: "The agent never sees this.",
  add_file: "Add a file",
  add_files: "Add files",
  remove: "Remove {name}",
  one_file: "1 file",
  many_files: "{count} files",
  uploading: "Sending {name}",
  share_location: "Share my location",
  shares_about: "To about a kilometre",
  shares_exactly: "Exactly where this device is",
  shared: "Your location goes with your answer",
  no_location: "This device doesn't give its location here.",
  yes: "Yes",
  no: "No",
  back: "Go back",

  sending: "Sending",
  changed: "This has changed since you saw it. Look again, then press.",
  unchanged: "That can't be done any more.",
  invalid: "Something is missing or wrong above.",
  sign_in_first: "Sign in first, then press again.",
  sign_in_to_see: "Sign in to see this.",
  sign_in: "Sign in",
  offline: "That didn't get through. Check the connection and press again.",
  busy: "That was a lot at once. Try again in a moment.",

  nothing: "There's nothing here",
  nothing_more: "The link may be old, or it was taken back. Ask whoever sent it for a new one.",
  no_script: "Answering here needs JavaScript.",
};

export type TerminalPageWords = typeof WORDS;

export function say(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole);
}
