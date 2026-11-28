// `import url from "worker:./file.ts"`: bundler/worker-plugin.ts builds the file as its own
// worker script and the import is that script's URL.
declare module "worker:*" {
  const url: string;
  export default url;
}
