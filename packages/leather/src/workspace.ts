import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

/**
 * The project Leather works in: one directory, usually a git checkout. Every
 * path a tool takes resolves inside it, through symlinks too.
 */
export class Workspace {
  private constructor(readonly root: string) {}

  static async open(root: string): Promise<Workspace> {
    return new Workspace(await realpath(root));
  }

  /** The absolute path for a path the model gave, or an error if it leaves the project. */
  async resolve(path: string): Promise<string> {
    const target = isAbsolute(path) ? resolve(path) : resolve(this.root, path);
    if (!this.contains(target)) throw new OutsideWorkspaceError(path);
    // The nearest part that exists decides where a symlink really points.
    let existing = target;
    for (;;) {
      try {
        const real = await realpath(existing);
        if (!this.contains(real)) throw new OutsideWorkspaceError(path);
        return target;
      } catch (error) {
        if (error instanceof OutsideWorkspaceError) throw error;
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        const parent = dirname(existing);
        if (parent === existing) return target;
        existing = parent;
      }
    }
  }

  /** A path relative to the root, for showing to the model and the person. */
  display(path: string): string {
    const rel = relative(this.root, path);
    return rel === "" ? "." : rel;
  }

  private contains(path: string): boolean {
    return path === this.root || path.startsWith(this.root + sep);
  }
}

export class OutsideWorkspaceError extends Error {
  constructor(path: string) {
    super(`${path} is outside the project. Leather only reads and writes inside the project root.`);
    this.name = "OutsideWorkspaceError";
  }
}
