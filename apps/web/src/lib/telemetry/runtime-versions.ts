export function logRuntimeVersions() {
  console.log(JSON.stringify({ event: "gymtrack.web.runtime.versions", node: process.versions.node, tz: process.versions.tz }));
}
