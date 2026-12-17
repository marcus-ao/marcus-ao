import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";

const srcBaseRestricted = [
  "../../*",
  "scripts/**",
  "tests/**",
  "**/scripts/**",
  "**/tests/**",
];

const eslintConfig = [
  {
    ignores: [
      ".agents/**",
      ".claude/**",
      ".codex/**",
      ".next/**",
      ".history/**",
      "build/**",
      "fonts-src/**",
      "node_modules/**",
      "out/**",
      "public/**",
      "next-env.d.ts",
      "tsconfig.tsbuildinfo",
    ],
  },
  ...nextVitals,
  ...nextTypeScript,
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [...srcBaseRestricted],
        },
      ],
    },
  },
  {
    files: ["src/lib/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            ...srcBaseRestricted,
            "../app/**",
            "../components/**",
            "../providers/**",
            "@/app/**",
            "@/components/**",
            "@/providers/**",
            "**/app/**",
            "**/components/**",
            "**/providers/**",
          ],
        },
      ],
    },
  },
  {
    files: ["src/components/ui/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            ...srcBaseRestricted,
            "../*",
            "@/app/**",
            "@/lib/config/**",
            "@/lib/content/**",
            "@/lib/media/**",
            "@/lib/og/**",
            "@/lib/search/**",
            "@/providers/**",
            "@/components/article/**",
            "@/components/catalog/**",
            "@/components/layout/**",
            "@/components/search/**",
            "@/components/embeds/**",
            "@/components/common/**",
          ],
        },
      ],
    },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
        },
      ],
      "@typescript-eslint/no-explicit-any": "error",
      "react/no-unescaped-entities": "off",
    },
  },
];

export default eslintConfig;
