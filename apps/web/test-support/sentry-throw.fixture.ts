export function scheduleThrow(name: string, message: string) {
  setTimeout(() => {
    const error = new Error(message);
    error.name = name;
    throw error;
  });
}
