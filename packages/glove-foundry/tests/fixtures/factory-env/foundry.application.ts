import { applicationInFiles } from "../../../src/default-application.js";

// Which environment the application is read with.
(globalThis as { toneOfApplication?: string }).toneOfApplication = process.env.TONE ?? "none";

export default applicationInFiles(process.env.FACTORY_ENV_TEST_DIRECTORY!);
