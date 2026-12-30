import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import module from "node:module";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "../../../../scripts/dev/ts-api.mjs";

const WEB_SRC = new URL("../", import.meta.url);
const CONTACT_COMPONENT = new URL("./gymtrack-whatsapp-contact.tsx", import.meta.url).href;
const REACT_URL = import.meta.resolve("react");

const stubs = new Map([
  [
    "lucide-react",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
const Icon = () => createElement("span", { "aria-hidden": "true" });
export const Check = Icon;
export const Copy = Icon;
export const ExternalLink = Icon;
export const MessageCircle = Icon;`,
  ],
  [
    "@/components/ui/button",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
export const Button = ({ children, asChild: _asChild, size: _size, variant: _variant, ...props }) =>
  createElement("button", props, children);`,
  ],
  [
    "@/components/ui/dialog",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
export const Dialog = ({ open, children }) => (open ? createElement("div", { role: "dialog" }, children) : null);
export const DialogContent = ({ children }) => createElement("div", null, children);
export const DialogHeader = ({ title, description }) =>
  createElement("div", null, createElement("h2", null, title), createElement("p", null, description));
export const DialogActions = ({ children }) => createElement("div", null, children);`,
  ],
  [
    "@/components/ui/field",
    `import { createElement } from ${JSON.stringify(REACT_URL)};
export const FieldLabel = ({ children, htmlFor }) => createElement("label", { htmlFor }, children);
export const operationalFieldClass = "field";`,
  ],
]);

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === CONTACT_COMPONENT && stubs.has(specifier)) {
      return { url: `data:text/javascript,${encodeURIComponent(stubs.get(specifier))}`, shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`${specifier.slice(2)}.ts`, WEB_SRC).href, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === CONTACT_COMPONENT) {
      const source = ts.transpileModule(readFileSync(new URL(url), "utf8"), {
        compilerOptions: { module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
      }).outputText;
      return { format: "module", source, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const { GymtrackWhatsappContact } = await import("./gymtrack-whatsapp-contact.tsx");

const TEST_CONTACT = {
  phone: "+212612345678",
  displayPhone: "+212 6 12 34 56 78",
  digits: "212612345678",
};

test("renders the WhatsApp action button, readable phone number as text, and lead sentence when configured", () => {
  const html = renderToStaticMarkup(
    createElement(GymtrackWhatsappContact, {
      context: "trial_confirmation",
      gymName: "Atlas Gym",
      lead: "Une question, ou une erreur dans votre demande ?",
      contactOverride: TEST_CONTACT,
    }),
  );

  assert.match(html, /Une question, ou une erreur dans votre demande \?/);
  assert.match(html, /Contacter GymTrack sur WhatsApp/);
  assert.match(html, /\+212 6 12 34 56 78/);
});

test("renders gracefully when unconfigured", () => {
  const hidden = renderToStaticMarkup(
    createElement(GymtrackWhatsappContact, {
      context: "trial_form",
      contactOverride: null,
    }),
  );
  assert.equal(hidden, "");

  const notice = renderToStaticMarkup(
    createElement(GymtrackWhatsappContact, {
      context: "trial_error",
      contactOverride: null,
      showUnavailableNotice: true,
    }),
  );
  assert.match(notice, /Contact WhatsApp momentanément indisponible\./);

  const suspension = renderToStaticMarkup(
    createElement(GymtrackWhatsappContact, {
      context: "suspension",
      gymName: "Atlas Gym",
      contactOverride: null,
    }),
  );
  assert.equal(suspension, '<p class="text-sm leading-relaxed text-muted-foreground">Contactez l’équipe GymTrack.</p>');
});

test("renders the suspension contact action with the gym name after configuration", () => {
  const html = renderToStaticMarkup(
    createElement(GymtrackWhatsappContact, {
      context: "suspension",
      gymName: "Atlas Gym",
      contactOverride: TEST_CONTACT,
    }),
  );
  assert.match(html, /Contacter GymTrack sur WhatsApp/);
  assert.match(html, /\+212 6 12 34 56 78/);
});
