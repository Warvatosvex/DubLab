// Мост к разделению «речь / фон» (Spleeter) из sherpa-onnx.
// В Java-обёртке библиотеки этой функции нет, есть только C-интерфейс, поэтому
// берём его через dlsym. Структуры повторяют sherpa-onnx/c-api/c-api.h версии 2.0.4.
#include <android/log.h>
#include <dlfcn.h>
#include <jni.h>
#include <stdint.h>
#include <string.h>

typedef struct { const char *vocals, *accompaniment; } Spleeter;
typedef struct { const char *model; } Uvr;
typedef struct { Spleeter spleeter; Uvr uvr; int32_t num_threads, debug; const char *provider; } Model;
typedef struct { Model model; } Config;
typedef struct { float **samples; int32_t num_channels, n; } Stem;
typedef struct { const Stem *stems; int32_t num_stems, sample_rate; } Output;

static const void *(*p_create)(const Config *);
static void (*p_destroy)(const void *);
static const Output *(*p_process)(const void *, const float *const *, int32_t, int32_t, int32_t);
static void (*p_free)(const Output *);

static int load(void) {
  if (p_free) return 1;
  void *h = dlopen("libsherpa-onnx-c-api.so", RTLD_NOW);
  if (!h) { __android_log_print(ANDROID_LOG_ERROR, "DubLab", "dlopen: %s", dlerror()); return 0; }
  p_create = dlsym(h, "SherpaOnnxCreateOfflineSourceSeparation");
  p_destroy = dlsym(h, "SherpaOnnxDestroyOfflineSourceSeparation");
  p_process = dlsym(h, "SherpaOnnxOfflineSourceSeparationProcess");
  p_free = dlsym(h, "SherpaOnnxDestroySourceSeparationOutput");
  return p_create && p_destroy && p_process && p_free;
}

JNIEXPORT jlong JNICALL Java_app_dublab_studio_Separator_create(JNIEnv *e, jclass c, jstring voc, jstring acc, jint threads) {
  if (!load()) return 0;
  const char *v = (*e)->GetStringUTFChars(e, voc, 0), *a = (*e)->GetStringUTFChars(e, acc, 0);
  Config cfg;
  memset(&cfg, 0, sizeof cfg);
  cfg.model.spleeter.vocals = v;
  cfg.model.spleeter.accompaniment = a;
  cfg.model.num_threads = threads;
  cfg.model.provider = "cpu";
  const void *h = p_create(&cfg);
  (*e)->ReleaseStringUTFChars(e, voc, v);
  (*e)->ReleaseStringUTFChars(e, acc, a);
  return (jlong)(intptr_t)h;
}

// in: [левый, правый]; out: [речь Л, речь П, фон Л, фон П]. Возвращает число отсчётов или -1.
JNIEXPORT jint JNICALL Java_app_dublab_studio_Separator_process(JNIEnv *e, jclass c, jlong h, jobjectArray in, jobjectArray out, jint rate) {
  jfloatArray l = (*e)->GetObjectArrayElement(e, in, 0), r = (*e)->GetObjectArrayElement(e, in, 1);
  jsize n = (*e)->GetArrayLength(e, l);
  jfloat *pl = (*e)->GetFloatArrayElements(e, l, 0), *pr = (*e)->GetFloatArrayElements(e, r, 0);
  const float *ch[2] = {pl, pr};
  const Output *o = p_process((const void *)(intptr_t)h, ch, 2, n, rate);
  (*e)->ReleaseFloatArrayElements(e, l, pl, JNI_ABORT);
  (*e)->ReleaseFloatArrayElements(e, r, pr, JNI_ABORT);
  if (!o) return -1;
  jint got = -1;
  if (o->num_stems >= 2 && o->sample_rate == rate) {
    got = n;
    for (int s = 0; s < 2; s++) if (o->stems[s].n < got) got = o->stems[s].n;
    for (int s = 0; s < 2; s++)
      for (int k = 0; k < 2; k++) {
        jfloatArray d = (*e)->GetObjectArrayElement(e, out, s * 2 + k);
        int src = k < o->stems[s].num_channels ? k : 0;
        (*e)->SetFloatArrayRegion(e, d, 0, got, o->stems[s].samples[src]);
        (*e)->DeleteLocalRef(e, d);
      }
  }
  p_free(o);
  return got;
}

JNIEXPORT void JNICALL Java_app_dublab_studio_Separator_destroy(JNIEnv *e, jclass c, jlong h) {
  if (h && p_destroy) p_destroy((const void *)(intptr_t)h);
}
