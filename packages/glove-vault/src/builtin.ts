// The tools every agent with a vault has. The names and marks are here, apart
// from their descriptions, because the executor needs them too and must not
// load anything it has no use for.

import type { Marks } from "./marks.js";

export const LIST_TOOL = "glove_vault_list";
export const SAVE_TOOL = "glove_vault_save";
export const HTTP_TOOL = "glove_http_request";
export const SIGN_TOOL = "glove_vault_sign";

export const HTTP_MARKS: Marks = {
  headers: { version: "0.1", kinds: ["secret", "login"], destination: "url" },
  body: { version: "0.1", kinds: ["secret", "login"], destination: "url" },
};

export const SIGN_MARKS: Marks = {
  key: { version: "0.1", kinds: ["key"], destination: "data" },
};
