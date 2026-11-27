// The prebuilt browser bundle of mammoth (no Node built-ins). Only the call SwiftCue uses is typed.
declare module "mammoth/mammoth.browser.js" {
  const mammoth: {
    extractRawText(input: { arrayBuffer: ArrayBuffer }): Promise<{ value: string; messages: unknown[] }>;
  };
  export default mammoth;
}
