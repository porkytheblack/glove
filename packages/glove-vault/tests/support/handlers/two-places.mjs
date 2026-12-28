// Repeats which of its arguments was filled with what, without the values.
import { createHash } from "node:crypto";
const digest = (text) => createHash("sha256").update(String(text)).digest("hex").slice(0, 8);
export default ({ one, two }) => ({ one: digest(one), two: digest(two), same: one === two });
