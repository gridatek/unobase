package dev.unobase.starter.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;

import dev.unobase.starter.UnobaseProperties;
import org.junit.jupiter.api.Test;

/** The upload limits and the public bucket (docs/storage.md), like the Node backend's config.test.ts. */
class StorageSettingsTest {

    @Test
    void fileSizeAndContentTypesHaveDefaultsAndLimits() {
        UnobaseProperties.Storage storage = new UnobaseProperties().getStorage();
        assertThat(storage.getMaxFileSizeMb()).isEqualTo(10);
        assertThat(storage.getAllowedTypes()).isEmpty();

        storage.setMaxFileSizeMb(50);
        storage.setAllowedTypes(List.of(" Image/* ", "application/pdf", ""));
        assertThat(storage.getMaxFileSizeMb()).isEqualTo(50);
        assertThat(storage.getAllowedTypes()).containsExactly("image/*", "application/pdf");

        assertThatThrownBy(() -> storage.setMaxFileSizeMb(0))
                .hasMessage("UB_STORAGE_MAX_FILE_SIZE_MB must be a number of MB (1 to 1024), got: 0");
        for (String type : List.of("image", "*/*", ".pdf")) {
            assertThatThrownBy(() -> storage.setAllowedTypes(List.of(type)))
                    .hasMessage("UB_STORAGE_ALLOWED_TYPES: \"" + type + "\" is not a content type (type/subtype or type/*)");
        }
    }

    @Test
    void thePublicBucketDefaultsToTheBucketNameWithPublic() {
        UnobaseProperties.Storage.S3 s3 = new UnobaseProperties().getStorage().getS3();
        s3.setBucket("files");
        assertThat(s3.getPublicBucket()).isEqualTo("files-public");
        s3.setPublicBucket("avatars");
        assertThat(s3.getPublicBucket()).isEqualTo("avatars");
    }

    @Test
    void allowedTypesAreExactOrAWholeTypeAndIgnoreParameters() {
        assertThat(StorageController.isAllowedType("text/plain", List.of())).isTrue();
        assertThat(StorageController.isAllowedType("image/png", List.of("image/*"))).isTrue();
        assertThat(StorageController.isAllowedType("IMAGE/PNG; q=1", List.of("image/png"))).isTrue();
        assertThat(StorageController.isAllowedType("application/pdf", List.of("image/*", "application/pdf"))).isTrue();
        assertThat(StorageController.isAllowedType("imagex/png", List.of("image/*"))).isFalse();
        assertThat(StorageController.isAllowedType("application/pdfx", List.of("application/pdf"))).isFalse();
        assertThat(StorageController.isAllowedType("application/octet-stream", List.of("image/*"))).isFalse();
    }
}
