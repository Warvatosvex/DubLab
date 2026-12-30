package app.dublab.studio;

/** Долгая работа, которая должна пережить свёрнутое приложение: разбор фильма или экспорт. */
interface Work extends AutoCloseable {
    interface Progress {
        void at(double p);
    }

    /** true — готово, false — остановили по просьбе */
    boolean run(Progress progress) throws Exception;

    void stop();

    @Override
    default void close() {}
}
