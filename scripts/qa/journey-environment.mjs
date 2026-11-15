export function journeyEnvironment(parent) {
  const allowed = new Set(['path', 'pathext', 'systemroot', 'windir', 'comspec', 'programfiles', 'programfiles(x86)', 'programw6432', 'home', 'userprofile', 'appdata', 'localappdata', 'temp', 'tmp', 'tmpdir', 'lang', 'lc_all', 'term', 'ci', 'circle_sha1', 'playwright_browsers_path', 'gymtrack_test_pg_bin']);
  return Object.fromEntries(Object.entries(parent).filter(([name]) => allowed.has(name.toLowerCase())));
}
