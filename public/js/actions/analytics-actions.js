import { fetchZoneAnalytics } from "../api.js";
import { captureZoneContext, isZoneContextCurrent } from "../request-context.js";
import { state } from "../state.js";

const rangeDays = {
  "24h": 1,
  "7d": 7,
  "30d": 30,
};

function isValidDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function createAnalyticsActions({ renderApp }) {
  let requestId = 0;

  async function loadZoneAnalytics(range = state.analyticsRange || "7d") {
    const context = captureZoneContext();

    if (!context.zoneId || state.selectingCloudflareAccount) {
      return;
    }

    const currentRequest = ++requestId;
    const isCurrent = () => currentRequest === requestId && isZoneContextCurrent(context);
    const selectedRange = Object.hasOwn(rangeDays, range) || range === "custom" ? range : "7d";
    const query = {
      days: selectedRange === "custom" ? 7 : rangeDays[selectedRange],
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
    const startDate = String(formData.get("startDate") || "").trim();
    const endDate = String(formData.get("endDate") || "").trim();

    if (!isValidDate(startDate) || !isValidDate(endDate)) {
      state.analyticsError = "请同时提供有效的统计开始日期和结束日期，格式为 YYYY-MM-DD";
      renderApp();
      return;
    }

    state.analyticsRange = "custom";
    state.analyticsStartDate = startDate;
    state.analyticsEndDate = endDate;
    await loadZoneAnalytics("custom");
  }

  return {
    changeAnalyticsRange,
    loadZoneAnalytics,
    submitAnalyticsRange,
  };
}
