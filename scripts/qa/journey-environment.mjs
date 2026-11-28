export function journeyEnvironment(parent, templatePort) {
  const allowed = new Set(['path', 'pathext', 'systemroot', 'windir', 'comspec', 'programfiles', 'programfiles(x86)', 'programw6432', 'home', 'userprofile', 'appdata', 'localappdata', 'temp', 'tmp', 'tmpdir', 'lang', 'lc_all', 'term', 'ci', 'circle_sha1', 'playwright_browsers_path', 'gymtrack_test_pg_bin']);
  const env = Object.fromEntries(Object.entries(parent).filter(([name]) => allowed.has(name.toLowerCase())));
  if (templatePort !== undefined) env.GYMTRACK_E2E_TEMPLATE_PORT = String(templatePort);
  return env;
}
