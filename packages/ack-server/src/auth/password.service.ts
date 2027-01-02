import { Injectable } from '@nestjs/common';
import { Algorithm, hash as argon2Hash, verify as argon2Verify } from '@node-rs/argon2';

const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
};

/** Argon2id password hashing (ADR-0007). Plaintext passwords are never stored. */
@Injectable()
export class PasswordService {
  private dummyHash: string | null = null;

  hash(password: string): Promise<string> {
    return argon2Hash(password, ARGON2_OPTIONS);
  }

  async verify(hashValue: string, password: string): Promise<boolean> {
    try {
      return await argon2Verify(hashValue, password);
    } catch {
      return false;
    }
  }

  /**
   * Performs a real hash verification against a throwaway hash so unknown
   * accounts do not short-circuit timing relative to known accounts.
   */
  async verifyDummy(password: string): Promise<false> {
    if (!this.dummyHash) {
      this.dummyHash = await this.hash('relayforge-timing-normalization-only');
    }
    await this.verify(this.dummyHash, password);
    return false;
  }
}
