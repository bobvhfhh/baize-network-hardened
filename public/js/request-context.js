import { state } from "./state.js";

export function captureAccountContext() {
  return {
    csrfToken: state.csrfToken,
    credentialId: state.activeCloudflareAccountId,
    generation: state.cloudflareDataGeneration,
  };
}

export function isAccountContextCurrent(context) {
  return Boolean(context) &&
    !state.selectingCloudflareAccount &&
    context.csrfToken === state.csrfToken &&
    context.credentialId === state.activeCloudflareAccountId &&
    context.generation === state.cloudflareDataGeneration;
}

export function captureZoneContext() {
  return {
    ...captureAccountContext(),
    zoneId: state.selectedZone?.id || "",
    zoneGeneration: state.zoneViewGeneration,
  };
}

export function isZoneContextCurrent(context) {
  return isAccountContextCurrent(context) &&
    context.zoneId === (state.selectedZone?.id || "") &&
    context.zoneGeneration === state.zoneViewGeneration;
}
