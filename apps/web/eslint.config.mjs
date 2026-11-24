import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "VariableDeclarator[id.typeAnnotation][id.typeAnnotation.typeAnnotation.type!='TSUnknownKeyword'][init.type='AwaitExpression'][init.argument.type='CallExpression'][init.argument.callee.property.name='json']",
          message:
            "Do not annotate await response.json() with a non-unknown type; parse or validate the payload instead.",
        },
        {
          selector:
            "VariableDeclarator[id.typeAnnotation][id.typeAnnotation.typeAnnotation.type!='TSUnknownKeyword'][init.type='AwaitExpression'][init.argument.type='CallExpression'][init.argument.callee.property.value='json']",
          message:
            "Do not annotate await response.json() with a non-unknown type; parse or validate the payload instead.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
