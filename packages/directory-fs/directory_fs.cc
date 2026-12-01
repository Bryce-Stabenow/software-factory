// Narrow POSIX directory-relative operations missing from Node's fs API.
// No operation accepts a path, follows a final symlink, or uses process cwd.
#include <node_api.h>
#include <uv.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <unistd.h>
#include <errno.h>
#include <string.h>
#include <string>

static napi_value failure(napi_env env, int code) {
  napi_value message, error, name;
  napi_create_string_utf8(env, strerror(code), NAPI_AUTO_LENGTH, &message);
  napi_create_error(env, nullptr, message, &error);
  napi_create_string_utf8(env, uv_err_name(uv_translate_sys_error(code)), NAPI_AUTO_LENGTH, &name);
  napi_set_named_property(env, error, "code", name);
  napi_throw(env, error);
  return nullptr;
}
static bool number(napi_env env, napi_value value, int* result) {
  if (!value || napi_get_value_int32(env, value, result) != napi_ok) {
    napi_throw_type_error(env, nullptr, "Expected an integer");
    return false;
  }
  return true;
}
static bool parent(napi_env env, napi_value value, int* fd) {
  if (!number(env, value, fd)) return false;
  struct stat info;
  if (fstat(*fd, &info) != 0) { failure(env, errno); return false; }
  if (!S_ISDIR(info.st_mode)) { failure(env, ENOTDIR); return false; }
  return true;
}
static bool entry(napi_env env, napi_value value, std::string* result) {
  size_t size;
  if (!value || napi_get_value_string_utf8(env, value, nullptr, 0, &size) != napi_ok || size == 0 || size > 255) {
    napi_throw_type_error(env, nullptr, "Expected a directory entry name");
    return false;
  }
  char name[256];
  napi_get_value_string_utf8(env, value, name, sizeof(name), &size);
  result->assign(name, size);
  if (*result == "." || *result == ".." || result->find('/') != std::string::npos || result->find('\0') != std::string::npos) {
    napi_throw_type_error(env, nullptr, "Paths are not permitted");
    return false;
  }
  return true;
}
static napi_value operation(napi_env env, napi_callback_info info) {
  napi_value args[4] = {};
  size_t count = 4;
  void* data;
  napi_get_cb_info(env, info, &count, args, nullptr, &data);
  const char* op = static_cast<const char*>(data);
  int from, to, flags, mode = 0600, result = 0;
  std::string name, target;
  if (!parent(env, args[0], &from) || !entry(env, args[1], &name)) return nullptr;
  if (strcmp(op, "open") == 0) {
    if (!number(env, args[2], &flags) || (count > 3 && !number(env, args[3], &mode))) return nullptr;
    result = openat(from, name.c_str(), flags | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK, mode);
  } else if (strcmp(op, "mkdir") == 0) {
    if (!number(env, args[2], &mode)) return nullptr;
    result = mkdirat(from, name.c_str(), mode);
  } else if (strcmp(op, "unlink") == 0) {
    bool directory = false;
    if (count > 2 && napi_get_value_bool(env, args[2], &directory) != napi_ok) {
      napi_throw_type_error(env, nullptr, "Expected a boolean"); return nullptr;
    }
    result = unlinkat(from, name.c_str(), directory ? AT_REMOVEDIR : 0);
  } else {
    if (!parent(env, args[2], &to) || !entry(env, args[3], &target)) return nullptr;
    result = strcmp(op, "rename") == 0
      ? renameat(from, name.c_str(), to, target.c_str())
      : linkat(from, name.c_str(), to, target.c_str(), 0);
  }
  if (result < 0) return failure(env, errno);
  napi_value value;
  napi_create_int32(env, result, &value);
  return value;
}
static napi_value init(napi_env env, napi_value exports) {
  for (const char* name : {"open", "mkdir", "rename", "link", "unlink"}) {
    napi_value fn;
    napi_create_function(env, name, NAPI_AUTO_LENGTH, operation, const_cast<char*>(name), &fn);
    napi_set_named_property(env, exports, name, fn);
  }
  return exports;
}
NAPI_MODULE(NODE_GYP_MODULE_NAME, init)
