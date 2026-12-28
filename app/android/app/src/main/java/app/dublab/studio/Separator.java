package app.dublab.studio;

/** Отделяет речь от музыки и шумов. См. src/main/cpp/separator.c */
final class Separator implements AutoCloseable {
    static {
        System.loadLibrary("onnxruntime");
        System.loadLibrary("sherpa-onnx-c-api");
        System.loadLibrary("dubsep");
    }

    private long handle;

    Separator(String vocals, String accompaniment, int threads) {
        handle = create(vocals, accompaniment, threads);
        if (handle == 0) throw new IllegalStateException("Не загрузилась модель разделения звука");
    }

    /** {речь Л, речь П, фон Л, фон П}, длина каждого массива — как у входа */
    float[][] split(float[] left, float[] right, int rate) {
        float[][] out = new float[4][left.length];
        if (process(handle, new float[][] {left, right}, out, rate) < 0) throw new IllegalStateException("Звук не разделился");
        return out;
    }

    @Override
    public void close() {
        destroy(handle);
        handle = 0;
    }

    private static native long create(String vocals, String accompaniment, int threads);

    private static native int process(long h, float[][] in, float[][] out, int rate);

    private static native void destroy(long h);
}
