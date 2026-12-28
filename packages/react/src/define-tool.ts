import type z from "zod";
import type { ReactNode } from "react";
import type { IGloveRunnable, ToolInclude } from "glove-core/glove";
import type { ToolCallContext, ToolSelectionContext } from "glove-core/core";
import type {
  ToolConfig,
  ToolDisplay,
  TypedDisplay,
  SlotDisplayStrategy,
  ToolResultData,
} from "./types";

interface DefineToolConfig<
  I extends z.ZodType,
  D extends z.ZodType,
  R extends z.ZodType = z.ZodVoid,
> {
  name: string;
  description: string;
  inputSchema: I;
  displayPropsSchema?: D;
  resolveSchema?: R;
  displayStrategy?: SlotDisplayStrategy;
  /**
   * Gate the tool behind a permission check.
   *
   * - `boolean` — applies to every invocation.
   * - `(input, call) => boolean | Promise<boolean>` — called with the
   *   model-supplied input on every call and awaited; resolve `true` to
   *   require a check for this call, `false` to skip it (e.g. read-only
   *   commands). `call` identifies the call being checked.
   */
  requiresPermission?: boolean | ((input: z.infer<I>, call?: ToolCallContext) => boolean | Promise<boolean>);
  /**
   * Whether an answer also holds for the same call made again (default). With
   * `false` each call is asked about, however often it is made.
   */
  rememberPermission?: boolean;
  unAbortable?: boolean;
  /**
   * Run `do` when the turn ends instead of when the model calls the tool:
   * for actions that must come after the reply, such as ending a call. The
   * model is told the call is queued; an aborted or failed turn drops it.
   */
  deferred?: boolean;
  /**
   * Decide, before each model request, whether this tool is offered. Called
   * with the tool's definition and `{ messages, tools, signal }`; absent
   * means always. A tool left out is refused if the model calls it anyway.
   */
  include?: ToolInclude;
  /**
   * The same arguments a tool folded into Glove gets, with a typed display.
   * `call` says which call this is: `{ uid, id?, name }`.
   */
  do: (
    input: z.infer<I>,
    display: TypedDisplay<z.infer<D>, z.infer<R>>,
    glove?: IGloveRunnable,
    signal?: AbortSignal,
    selection?: ToolSelectionContext,
    call?: ToolCallContext,
  ) => Promise<unknown>;
  render?: (props: {
    props: z.infer<D>;
    resolve: (value: z.infer<R>) => void;
    reject: (reason?: string) => void;
  }) => ReactNode;
  renderResult?: (props: {
    data: unknown;
    output?: string;
    status: "success" | "error" | "aborted";
  }) => ReactNode;
}

export function defineTool<
  I extends z.ZodType,
  D extends z.ZodType,
  R extends z.ZodType = z.ZodVoid,
>(config: DefineToolConfig<I, D, R>): ToolConfig<z.infer<I>> {
  return {
    name: config.name,
    description: config.description,
    // Safe cast: I extends z.ZodType, so I is assignable to z.ZodType<z.infer<I>>
    // but Zod v4 internals make this hard to express generically
    inputSchema: config.inputSchema as any,
    requiresPermission: config.requiresPermission,
    rememberPermission: config.rememberPermission,
    unAbortable: config.unAbortable,
    deferred: config.deferred,
    include: config.include,
    displayStrategy: config.displayStrategy,

    do: async (
      input: z.infer<I>,
      display: ToolDisplay,
      glove?: IGloveRunnable,
      signal?: AbortSignal,
      selection?: ToolSelectionContext,
      call?: ToolCallContext,
    ): Promise<ToolResultData> => {
      const typed: TypedDisplay<z.infer<D>, z.infer<R>> = {
        pushAndWait: (data) => display.pushAndWait({ input: data }),
        pushAndForget: (data) => display.pushAndForget({ input: data }),
      };

      const result = await config.do(input, typed, glove, signal, selection, call);

      // Auto-wrap raw return values into ToolResultData
      if (
        result !== null &&
        typeof result === "object" &&
        "status" in result &&
        "data" in result
      ) {
        return result as ToolResultData;
      }
      return { status: "success", data: result };
    },

    render: config.render
      ? (slotProps) =>
          config.render!({
            props: slotProps.data,
            resolve: slotProps.resolve as (value: z.infer<R>) => void,
            reject: slotProps.reject,
          })
      : undefined,

    renderResult: config.renderResult,
  };
}
