import { isCallError } from "mygo-runtime";
import { ThumbGen, type GenerateRequest, type Result, type Source } from "../mygo";

export type { GenerateRequest, Result, Source };
export { isCallError };

/** 把 Go 调用异常转成可展示的文案。 */
export function errorMessage(err: unknown): string {
  if (isCallError(err)) return err.message;
  if (err instanceof Error) return err.message;
  return String(err);
}

/** 绑定方法的薄封装，组件里只关心业务状态。 */
export const api = {
  openFolder: () => ThumbGen.openFolder(),
  openVideo: () => ThumbGen.openVideo(),
  pickOutputDir: () => ThumbGen.pickOutputDir(),
  openPath: (path: string) => ThumbGen.openPath(path),
  generate: (req: GenerateRequest) => ThumbGen.generate(req),
  revealResult: (id: string) => ThumbGen.revealResult(id),
  frameBase: (id: string) => ThumbGen.frameBase(id),
};