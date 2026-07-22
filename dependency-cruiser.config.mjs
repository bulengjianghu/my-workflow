/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    {
      name: 'contracts-cannot-depend-upward',
      severity: 'error',
      from: { path: '(^|/)packages/contracts/' },
      to: { path: '(^|/)(packages/(core|application|adapters)|apps)/' },
    },
    {
      name: 'core-cannot-depend-upward',
      severity: 'error',
      from: { path: '(^|/)packages/core/' },
      to: { path: '(^|/)(packages/(application|adapters)|apps)/' },
    },
    {
      name: 'application-cannot-depend-on-adapters-or-desktop',
      severity: 'error',
      from: { path: '(^|/)packages/application/' },
      to: { path: '(^|/)(packages/adapters|apps)/' },
    },
    {
      name: 'adapters-cannot-depend-on-desktop',
      severity: 'error',
      from: { path: '(^|/)packages/adapters/' },
      to: { path: '(^|/)apps/' },
    },
    {
      name: 'core-must-remain-platform-independent',
      severity: 'error',
      from: { path: '(^|/)packages/core/' },
      to: {
        path: '^(electron|react|react-dom|better-sqlite3|node:child_process|node:fs|node:os|node:path|child_process|fs|os|path)(/|$)',
      },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
    },
    tsConfig: {
      fileName: 'tsconfig.json',
    },
  },
};
