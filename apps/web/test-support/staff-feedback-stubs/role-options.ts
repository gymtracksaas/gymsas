export async function loadStaffRoleOptions() {
  return {
    kind: "ready",
    page: {
      items: [
        { id: "00000000-0000-4000-8000-000000000201", organizationId: "00000000-0000-4000-8000-000000000001", name: "Caissier", catalogVersion: 1, permissions: [], createdAt: "2026-10-01T00:00:00.000Z" },
        { id: "00000000-0000-4000-8000-000000000202", organizationId: "00000000-0000-4000-8000-000000000001", name: "Reception", catalogVersion: 1, permissions: [], createdAt: "2026-10-01T00:00:00.000Z" },
      ],
      limit: 100, offset: 0, hasMore: false,
      catalog: { catalogVersion: 1, items: [], cashierPreset: { name: "Caissier", permissionKeys: [] } },
    },
  };
}
