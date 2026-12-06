import { fetchZoneAnalytics } from "../api.js";
import { captureZoneContext, isZoneContextCurrent } from "../request-context.js";
import { state } from "../state.js";

const rangeDays = {
  "24h": 1,
  "7d": 7,
  "30d": 30,
};

export function createAnalyticsActions({ renderApp }) {
  let requestId = 0;

  async function loadZoneAnalytics(range = state.analyticsRange || "7d") {
    const context = captureZoneContext();

    if (!context.zoneId || state.selectingCloudflareAccount) {
      return;
    }

    const currentRequest = ++requestId;
    const isCurrent = () => currentRequest === requestId && isZoneContextCurrent(context);
    const selectedRange = rangeDays[range] || range === "custom" ? range : "7d";
    const query = {
      days: rangeDays[selectedRange] || 7,
      startDate: state.analyticsStartDate,
      endDate: state.analyticsEndDate,
    };
    state.analyticsRange = selectedRange;
    state.loadingAnalytics = true;
    state.analyticsError = "";
    state.analytics = null;
    renderApp();

    try {
      const analytics = await fetchZoneAnalytics(context.zoneId, query);
      if (isCurrent()) state.analytics = analytics;
    } catch (error) {
      if (isCurrent()) state.analyticsError = error.message;
    } finally {
      if (isCurrent()) {
        state.loadingAnalytics = false;
        renderApp();
      }
    }
  }

  async function changeAnalyticsRange(range) {
    state.analyticsStartDate = "";
    state.analyticsEndDate = "";
    await loadZoneAnalytics(range);
  }

  async function submitAnalyticsRange(event) {
    event.preventDefault();
    const form = document.querySelector("#analytics-range-form");
    const formData = form ? new FormData(form) : new FormData();
    state.analyticsRange = "custom";
    state.analyticsStartDate = String(formData.get("startDate") || "").trim();
    state.analyticsEndDate = String(formData.get("endDate") || "").trim();
    await loadZoneAnalytics("custom");
  }

  return {
    changeAnalyticsRange,
    loadZoneAnalytics,
    submitAnalyticsRange,
  };
}
