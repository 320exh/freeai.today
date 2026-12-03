const LOCAL_PREVIEW_PASSCODE = "local-e2e-passcode";

export const LOCAL_PREVIEW_AUTHORIZATION =
  `Basic ${Buffer.from(`preview:${LOCAL_PREVIEW_PASSCODE}`).toString("base64")}`;

export { LOCAL_PREVIEW_PASSCODE };
