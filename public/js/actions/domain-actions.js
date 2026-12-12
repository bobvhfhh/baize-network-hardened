import { createZone, fetchZones } from "../api.js";
import { captureAccountContext, isAccountContextCurrent } from "../request-context.js";
import { routeToZone, updateRoute } from "../router.js";
import {
  resetAutomationState,
  invalidateDomainToolsView,
  resetNameservers,
  resetDeveloperResourceDetail,
  resetDeveloperResourceModal,
  resetOperationHistoryState,
  resetSpeedState,
  resetZoneData,
  state,
} from "../state.js";

export function createDomainActions({ loadZoneSectionData, renderApp, showNotice, onZoneCreated = () => {} }) {
  let listSequence = 0;
  let pendingAdd = null;

  async function loadZones({ throwOnError = false } = {}) {
    const scope = captureAccountContext();

    if (!isAccountContextCurrent(scope)) {
      return;
    }

    const sequence = ++listSequence;
    const ownsLoad = () => sequence === listSequence && isAccountContextCurrent(scope);
    state.loadingZones = true;
    state.zoneError = "";
    state.zones = [];
    renderApp();

    try {
      const zones = await fetchZones();

      if (!ownsLoad()) {
        return;
      }

      state.zones = zones;
      updateRoute();

      if (state.view === "zone") {
        state.selectedZone =
          state.zones.find((zone) => zone.id === state.selectedZone?.id) || state.selectedZone;

        await loadZoneSectionData();
      }
    } catch (error) {
      if (!ownsLoad()) {
        return;
      }

      state.zoneError = error.message;

      if (throwOnError) {
        throw error;
      }
    } finally {
      if (ownsLoad()) {
        state.loadingZones = false;
        renderApp();
      }
    }
  }

  async function addDomain(event) {
    event.preventDefault();
    const scope = captureAccountContext();

    if (!isAccountContextCurrent(scope) || (pendingAdd && isAccountContextCurrent(pendingAdd.scope))) {
      return;
    }

    const input = document.querySelector("#domain-input");
    const domain = String(input?.value || "").trim().toLowerCase();
    state.domainDraft = domain;

    if (!domain) {
      showNotice("请输入要添加的域名");
      return;
    }

    const owner = { scope, viewGeneration: state.zoneViewGeneration };
    pendingAdd = owner;
    const ownsPendingAdd = () => pendingAdd === owner && isAccountContextCurrent(scope);
    const ownsAdd = () => ownsPendingAdd() && owner.viewGeneration === state.zoneViewGeneration;
    state.addingDomain = true;
    state.notice = "";
    renderApp();

    try {
      const zone = await createZone({
        name: domain,
        type: "full",
        jumpStart: false,
      });

      if (!ownsAdd()) {
        return;
      }

      state.domainDraft = "";
      state.notice = `${zone.name || domain} 已提交到 Cloudflare`;
      onZoneCreated(zone);
      await loadZones({ throwOnError: false });
    } catch (error) {
      if (ownsAdd()) {
        state.notice = error.message;
      }
    } finally {
      if (ownsPendingAdd()) {
        pendingAdd = null;
        state.addingDomain = false;
        renderApp();
      }
    }
  }

  function openMainSection(section) {
    const nextSection = section || "domain";

    if (state.mainSection !== nextSection || state.view !== "domains") {
      invalidateDomainToolsView();
      resetNameservers();
      resetZoneData();
      resetSpeedState();
      resetAutomationState();
      resetOperationHistoryState();
      resetDeveloperResourceDetail();
      resetDeveloperResourceModal();
      state.developerResourceLoadedType = "";
      state.developerResourceNotice = "";
      state.workerTemplateNotice = "";
      state.zoneViewIdentity = "";
    }

    state.mainSection = nextSection;
    state.view = "domains";
    state.selectedZone = null;

    if (location.hash) {
      history.replaceState(null, "", location.pathname);
    }

    renderApp();
  }

  function openZone(zoneId) {
    if (state.loadingZones || state.selectingCloudflareAccount) {
      return;
    }

    const zone = state.zones.find((item) => item.id === zoneId);

    if (zone) {
      routeToZone(zone);
    }
  }

  async function copyToClipboard(event, value) {
    event.stopPropagation();
    await navigator.clipboard.writeText(value);
    showNotice("已复制到剪贴板");
  }

  return {
    addDomain,
    copyToClipboard,
    loadZones,
    openMainSection,
    openZone,
  };
}
