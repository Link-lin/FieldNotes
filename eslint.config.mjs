import next from "eslint-config-next";
import nextTs from "eslint-config-next/typescript";

const config = [
  ...next,
  ...nextTs,
  { ignores: [".next/**", "node_modules/**", ".pgdata/**", "next-env.d.ts"] },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["tailwindcss", "tailwindcss/*", "styled-components", "@emotion/*"],
              message: "Use CSS Modules and role tokens in src/styles/tokens.css rather than Tailwind or CSS-in-JS.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/components/**/*.{ts,tsx}", "src/features/**/*.{ts,tsx}", "src/lib/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/server/*", "kysely", "pg", "tailwindcss", "styled-components", "@emotion/*"],
              message:
                "Client/UI modules must not import server-only modules, database clients, or third-party CSS engines.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/features/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.name='navigator'][property.name='onLine']",
          message:
            "Use useOnline() from @/lib/map-support instead of reading navigator.onLine directly in feature components (avoids SSR hydration mismatches).",
        },
      ],
    },
  },
  {
    files: ["src/shared/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@/server/*",
                "@/features/*",
                "@/components/*",
                "@/lib/*",
                "react",
                "next",
                "next/*",
                "kysely",
                "pg",
              ],
              message:
                "src/shared must remain pure isomorphic domain code with no server, UI, React, Next, or DB imports.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/server/modules/**/*.service.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["next", "next/*"],
              message: "Server services must not import next/*; keep HTTP/routing concerns in Route Handlers.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/server/modules/**/*.repository.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["next", "next/*", "@/server/auth/access"],
              message: "Repositories are SQL-only; keep access checks in services and HTTP concerns in Route Handlers.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/server/modules/**/*.rules.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["next", "next/*", "@/server/core/db/client", "pg"],
              message: "Domain *.rules.ts modules must remain pure logic with no database client or Next.js imports.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/app/api/**/route.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/*.repository", "@/**/*.repository"],
              message: "API Route Handlers must call services rather than importing *.repository directly.",
            },
          ],
        },
      ],
    },
  },
];

export default config;
