export function vitestIncludePatterns(files) {
  return files.map(file => file.replaceAll('\\', '/').replace(/[\\*?[\]{}()!+@]/g, '\\$&'));
}
