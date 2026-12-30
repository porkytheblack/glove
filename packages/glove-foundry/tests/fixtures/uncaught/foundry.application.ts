import { join } from "node:path";
import { defineApplication } from "../../../src/application.js";
import { FileFoundryDataAdapter } from "../../../src/file-data.js";
import { route } from "./mail.js";

export default defineApplication({
  name: "Uncaught",
  data: new FileFoundryDataAdapter({ file: join(process.env.FOUNDRY_TEST_DIR!, "foundry.json") }),
  routes: [route],
});
