import { resetZoneData, state } from "./state.js";
import { zoneSectionTitles } from "./constants.js";

const zoneRoutePattern = /^#\/zones\/([a-z0-9]{32})(?:\/([a-z-]+))?$/i;

function syncZoneView(zoneId = "", section = "dns") {
  const identity = zoneId ? `${zoneId}/${section}` : "";
  if (state.zoneViewIdentity !== identity) {
    resetZoneData();
    state.zoneViewIdentity = identity;
  }
}

export function updateRoute() {
  const match = location.hash.match(zoneRoutePattern);

  if (!match) {
    syncZoneView();
    state.view = "domains";
    state.selectedZone = null;
    state.zoneSection = "dns";
    return;
  }

  const zoneId = match[1];
  const section = Object.hasOwn(zoneSectionTitles, match[2]) ? match[2] : "dns";
  const zone = state.zones.find((item) => item.id === zoneId);
  syncZoneView(zoneId, section);
  state.view = "zone";
  state.mainSection = "domain";
  state.zoneSection = section;
  state.selectedZone = zone ||
    (state.selectedZone?.id === zoneId ? state.selectedZone : { id: zoneId, name: "Loading" });
}

export function routeToZone(zone, section = "dns") {
  section = Object.hasOwn(zoneSectionTitles, section) ? section : "dns";
  syncZoneView(zone.id, section);
  state.selectedZone = zone;
  location.hash = `#/zones/${zone.id}/${section}`;
}

export function routeToZoneSection(section) {
  if (!state.selectedZone?.id || !Object.hasOwn(zoneSectionTitles, section)) {
    return;
  }

  syncZoneView(state.selectedZone.id, section);
  location.hash = `#/zones/${state.selectedZone.id}/${section}`;
}

export function backToDomains() {
  syncZoneView();
  state.selectedZone = null;
  state.view = "domains";
  state.mainSection = "domain";
  location.hash = "";
}
