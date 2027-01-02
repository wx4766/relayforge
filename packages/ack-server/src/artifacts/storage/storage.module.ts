import { Module } from '@nestjs/common';
import { OBJECT_STORAGE } from './object-storage';
import { createObjectStorage } from './storage.config';

/**
 * Provides the ObjectStorage implementation selected by configuration. The
 * adapter is constructed lazily-safe (no network calls at construction), so the
 * worker process can load AppModule without an object store round-trip.
 */
@Module({
  providers: [{ provide: OBJECT_STORAGE, useFactory: () => createObjectStorage() }],
  exports: [OBJECT_STORAGE],
})
export class StorageModule {}
