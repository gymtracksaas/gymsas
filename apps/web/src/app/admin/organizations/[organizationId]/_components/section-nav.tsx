import {
  WORKSPACE_SECTION_LIST,
  workspaceSectionHref,
  type WorkspaceSection,
} from "./workspace-sections";

/**
 * In-page section navigation (GYM-32, G1).
 *
 * Plain `<a href="#...">` anchors, so it works with zero JavaScript, is
 * keyboard-operable by default, and keeps the browser's native scroll, focus and
 * URL-fragment behaviour. No client state, no router.
 *
 * Each target carries `scroll-mt-*` in `page.tsx` so a section heading is never
 * hidden underneath a sticky header after the jump.
 */
export function SectionNav({
  sections = WORKSPACE_SECTION_LIST,
}: {
  sections?: readonly WorkspaceSection[];
}) {
  return (
    <nav
      aria-label="Organization workspace sections"
      className="mt-6 rounded-xl border border-slate-800 bg-slate-900/80 px-4 py-3"
    >
      <div className="flex items-center gap-3">
        <span aria-hidden="true" className="h-px w-6 shrink-0 bg-slate-700" />
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-slate-400">
          On this page
        </p>
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-2 text-sm">
        {sections.map((section) => (
          <li key={section.id}>
            <a
              className="rounded font-medium text-emerald-300 underline-offset-4 transition-colors hover:text-emerald-200 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
              href={workspaceSectionHref(section)}
            >
              {section.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}