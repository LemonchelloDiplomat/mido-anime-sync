# Mido UI design system

## Goals

- Keep the current dark-first visual identity while replacing scattered color literals with semantic tokens.
- Use semantic tokens for both the legacy interface and new components.
- Keep the application usable offline. Fonts must not be fetched from a third-party CDN at runtime.
- Respect reduced-motion preferences and provide visible keyboard focus.
- Prepare a shadcn/ui-compatible component layout without changing library, sync, or provider behavior.

## Current implementation

- `src/styles/tokens.css` is the source of truth for semantic colors, surfaces, radii, typography, shadows, and motion timing.
- Tailwind CSS v4 is integrated through `@tailwindcss/vite`; only theme and utilities layers are imported, deliberately excluding Preflight to protect the existing UI.
- `src/main.tsx` loads tokens before legacy styles.
- `src/styles.css` consumes semantic foreground/background tokens and defines shared focus, selection, and reduced-motion defaults.
- `components.json` defines the shadcn/ui New York style, CSS-variable theme, and Lucide icon convention.
- `src/lib/utils.ts` exports `cn` using clsx and tailwind-merge.
- `src/components/ui` now contains shared Button, Badge, Card, Input, Separator, and Skeleton primitives.
- Lucide React and Framer Motion are installed for subsequent feature migration. Existing component CSS remains intact until each screen is migrated.

## Token contract

Color tokens use HSL channel values so they can be consumed as `hsl(var(--token))` by shadcn-style components. Semantic roles include background, foreground, card, popover, primary, secondary, muted, accent, destructive, border, input, and ring. Additional success, warning, info, and sidebar tokens cover product-specific states.

The default theme is dark. A `.theme-light` token override is included for a later user-selectable theme. It is not enabled automatically.

## Component conventions

- New reusable primitives belong in `src/components/ui`.
- Feature-specific components stay with their feature.
- Use Lucide React icons instead of emoji or hand-drawn text glyphs for interface controls.
- Use Radix primitives for dialogs, menus, selects, tabs, tooltips, and accessible popovers.
- Use Framer Motion only for meaningful state transitions. Respect `prefers-reduced-motion`.
- Keep business logic outside visual primitives. Components receive values and callbacks through props.

## Dependency integration

The repository uses a committed npm lockfile and CI installs with `npm ci`. Tailwind CSS v4, its Vite plugin, Radix primitives, class-variance-authority, clsx, tailwind-merge, Lucide React, and Framer Motion are declared in `package.json` and resolved in the committed `package-lock.json`. Clean installs must continue to use `npm ci` in CI.

## Non-goals

This stage does not change IndexedDB, repository implementations, provider adapters, sync orchestration, import/export formats, account credentials, or user library data.
