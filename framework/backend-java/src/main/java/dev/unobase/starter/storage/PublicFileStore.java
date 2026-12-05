package dev.unobase.starter.storage;

/**
 * The store of public files (docs/storage.md), next to the {@link FileStore} of private ones: a bucket browsers read
 * straight from, or the {@code public} folder of local storage.
 */
public record PublicFileStore(FileStore store) {
}
