// The canvas imports its stylesheets as files (`with { type: "file" }`): Bun gives the emitted
// file's URL. workflow-canvas.tsx references this file, so every program that compiles the canvas,
// in any app, sees these declarations.
declare module "*/workflow-canvas.css" {
  const url: string;
  export default url;
}

declare module "@xyflow/react/dist/base.css" {
  const url: string;
  export default url;
}
