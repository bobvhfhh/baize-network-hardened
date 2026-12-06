export const pagesBuildFields = [
  ["productionBranch", "生产分支"],
  ["buildCommand", "构建命令"],
  ["destinationDir", "输出目录"],
  ["rootDir", "根目录"],
];

export function loadedPagesBuildConfig(detail) {
  const config = detail?.item?.buildConfig;

  if (config && typeof config === "object" && !Array.isArray(config) &&
      pagesBuildFields.every(([key]) => typeof config[key] === "string")) {
    return config;
  }

  const branch = detail?.item?.productionBranch;

  return config === null && typeof branch === "string" && branch.trim() ? {
    productionBranch: branch, buildCommand: null, destinationDir: null, rootDir: null,
  } : null;
}
