#ifndef APERDEX_CORE_H
#define APERDEX_CORE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct AperdexHandle AperdexHandle;

AperdexHandle *aperdex_open(const char *data_dir, const char *models_dir);
void aperdex_close(AperdexHandle *handle);
void aperdex_free_string(char *ptr);

char *aperdex_index_dir(AperdexHandle *handle, const char *photos_dir);
char *aperdex_status_json(AperdexHandle *handle);
char *aperdex_search_json(AperdexHandle *handle, const char *params_json);
char *aperdex_similar_groups_json(AperdexHandle *handle, float threshold);
char *aperdex_cull_json(AperdexHandle *handle, int64_t photo_id, const char *cull_json);
char *aperdex_set_device_state_json(AperdexHandle *handle, const char *device_json);
char *aperdex_run_self_check_json(AperdexHandle *handle);

#ifdef __cplusplus
}
#endif

#endif /* APERDEX_CORE_H */
