export function createLocalUtilityFixture() {
  return {
    kind: 'controlled-local-e2e-fixture',
    networkAccess: false,
    cli: {
      test: {
        terminalOutcome: {
          schemaVersion: '1',
          type: 'completed',
          summary: 'Local deterministic Test node completed.',
        },
      },
    },
  };
}
