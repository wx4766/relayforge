import { describe, expect, it } from 'vitest';
import {
  isGitHubEnabled,
  isRepositoryAllowed,
  loadGitHubIntegrationConfig,
} from '../../applications/relayforge-engineering/backend/src/patches/github/github.config';

describe('C2 GitHub repository allowlist fail-closed', () => {
  it('disables the integration when token or allowlist is missing', () => {
    const noToken = loadGitHubIntegrationConfig({ GITHUB_ALLOWED_REPOSITORIES: 'org/repo' });
    const noAllowlist = loadGitHubIntegrationConfig({ GITHUB_TOKEN: 'ghp_example' });
    expect(isGitHubEnabled(noToken)).toBe(false);
    expect(isGitHubEnabled(noAllowlist)).toBe(false);
    expect(isGitHubEnabled(loadGitHubIntegrationConfig({}))).toBe(false);
  });

  it('normalizes allowlist entries and denies every non-listed repository', () => {
    const config = loadGitHubIntegrationConfig({
      GITHUB_TOKEN: 'ghp_example',
      GITHUB_ALLOWED_REPOSITORIES: ' Org/Sandbox , org/sandbox, ,other/repo ',
    });
    expect(isGitHubEnabled(config)).toBe(true);
    expect(config.allowedRepositories).toEqual(['org/sandbox', 'other/repo']);
    expect(isRepositoryAllowed(config, 'ORG/SANDBOX')).toBe(true);
    expect(isRepositoryAllowed(config, ' org/sandbox ')).toBe(true);
    expect(isRepositoryAllowed(config, 'other/repo')).toBe(true);
    for (const denied of ['org/other', 'org/sandbox-extra', 'evil.com/org/sandbox', '']) {
      expect(isRepositoryAllowed(config, denied), denied).toBe(false);
    }
  });
});
