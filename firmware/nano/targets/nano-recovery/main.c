/* SPDX-License-Identifier: GPL-3.0-or-later. Copyright © 2026 Andrii Vynohradov. */

#include <stdio.h>
#include <string.h>
#include "mbedtls/sha256.h"
#include "esp_image_format.h"
#include "esp_partition.h"
#include "esp_ota_ops.h"

// Do not remap the running application's flash. The Dev bootloader already
// parsed this image. Recompute its appended digest through bounded reads.
static esp_err_t running_digest(const esp_partition_t *app, const esp_partition_pos_t *pos,
                                esp_image_metadata_t *metadata) {
    esp_image_header_t header;
    esp_err_t status = esp_partition_read(app, 0, &header, sizeof(header));
    if (status != ESP_OK) return status;
    if (header.magic != ESP_IMAGE_HEADER_MAGIC || !header.hash_appended ||
        !header.segment_count || header.segment_count > ESP_IMAGE_MAX_SEGMENTS)
        return ESP_ERR_IMAGE_INVALID;
    status = esp_image_get_metadata(pos, metadata);
    if (status != ESP_OK) return status;
    if (metadata->image_len <= ESP_IMAGE_HASH_LEN || metadata->image_len > app->size)
        return ESP_ERR_IMAGE_INVALID;
    uint32_t length = metadata->image_len - ESP_IMAGE_HASH_LEN;
    uint8_t buffer[1024], digest[ESP_IMAGE_HASH_LEN];
    mbedtls_sha256_context ctx;
    mbedtls_sha256_init(&ctx);
    if (mbedtls_sha256_starts(&ctx, 0)) status = ESP_FAIL;
    for (uint32_t offset = 0; status == ESP_OK && offset < length;) {
        size_t n = length - offset;
        if (n > sizeof(buffer)) n = sizeof(buffer);
        status = esp_partition_read(app, offset, buffer, n);
        if (status == ESP_OK && mbedtls_sha256_update(&ctx, buffer, n)) status = ESP_FAIL;
        offset += n;
    }
    if (status == ESP_OK && mbedtls_sha256_finish(&ctx, digest)) status = ESP_FAIL;
    mbedtls_sha256_free(&ctx);
    if (status != ESP_OK) return status;
    return memcmp(digest, metadata->image_digest, sizeof(digest)) ? ESP_ERR_IMAGE_INVALID : ESP_OK;
}

// Standalone development diagnostic image. Never switch a slot based on image
// structure alone. A trusted release and a compatible rollback set are required.
void app_main(void) {
    const esp_partition_t *running = esp_ota_get_running_partition();
    for (unsigned slot = 0; slot < 2; slot++) {
        const esp_partition_t *app = esp_partition_find_first(ESP_PARTITION_TYPE_APP,
            ESP_PARTITION_SUBTYPE_APP_OTA_0 + slot, NULL);
        if (!app) {
            printf("ota_%u missing\n", slot);
            continue;
        }
        esp_partition_pos_t position = {.offset = app->address, .size = app->size};
        esp_image_metadata_t metadata = {0};
        bool active = running && running->address == app->address;
        esp_err_t status = active ? running_digest(app, &position, &metadata)
                                  : esp_image_verify(ESP_IMAGE_VERIFY, &position, &metadata);
        printf("ota_%u running=%d image=%s bytes=%lu\n", slot, active,
               esp_err_to_name(status), (unsigned long)metadata.image_len);
    }
}
