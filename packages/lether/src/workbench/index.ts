/** The workbench area's public API. */
export {
  HostWorkbench, PathError, WorkbenchError, hashContent,
  type ExecOptions, type ExecResult, type ExternalChange, type ExternalChangeListener, type IntegrationResult,
  type JobInfo, type JobRead, type JobStatus, type ServiceOptions, type ServiceStart, type ShellOptions, type ShellOutcome,
  type WorktreeDiff, type WorktreeInfo,
} from "../workbench.js";
export { ShellEnvironment, replayable } from "./shell-env.js";
export { EnvSecrets, redactSecrets, containsSecret, isCredentialEnvName, isMaskableValue, isSecretName } from "./secrets.js";
export { DEFAULT_WORKBENCH_ACCESS, WorkbenchFs, workbenchFs } from "./vfs.js";
export { SandboxRefusal, workbenchSandboxBackend, type WorkbenchSandboxOptions } from "./sandbox.js";
export { describeChange, workbenchExtension, type WorkbenchExtensionOptions } from "./extension.js";
