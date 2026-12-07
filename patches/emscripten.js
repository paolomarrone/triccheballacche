// Emscripten 7.0.3 calls suspend() on closed contexts, which rejects the promise.
addToLibrary({
    emscripten_destroy_audio_context: handle => {
#if ASSERTIONS || WEBAUDIO_DEBUG
        emAudioExpectContext(handle, "emscripten_destroy_audio_context");
#endif
        const context = emAudio[handle];
        if (context.state !== "closed") context.suspend();
        delete emAudio[handle];
    }
});
