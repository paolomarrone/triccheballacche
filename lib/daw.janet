# Public score API: Janet reads product metadata and passes owned descriptions to C.
(import ./lib/pattern :as daw-pattern)

(def daw/nodes @{})
(def daw/products @{})
(def daw/mixer-parameters
  [{:index 0 :name :gain :label "Gain" :unit "linear"
    :min 0 :max 4 :default 1 :integer false :direction :input :map :linear}
   {:index 1 :name :pan :label "Pan" :unit ""
    :min -1 :max 1 :default 0 :integer false :direction :input :map :linear}])

(def daw/node "(daw/node id) Look up a node by its stable keyword." native/node)

(defn daw/info
  "Return immutable parameter descriptions for a plugin or mixer."
  [node]
  (or (daw/nodes node) (error "invalid node handle")))

(defn daw/product
  "Return the full product metadata; nil for mixers."
  [node]
  (daw/info node)
  (daw/products node))

(defn daw/parameter
  "Look up a description in daw/info by keyword or index."
  [parameters key]
  (def p
    (if (and (number? key) (= key (math/floor key)) (<= 0 key) (< key (length parameters)))
      (parameters key)
      (find |(= ($ :name) key) parameters)))
  (or p (error (string "unknown parameter " key))))

(defn daw/plugin
  "Pass a plugin reference or path, then parameter dictionaries in override order. A leading keyword gives a stable live identity."
  [id-or-path & args]
  (def named (keyword? id-or-path))
  (def path (if named (args 0) id-or-path))
  (def plugin (plugin/read path))
  (def defaults (array ;(plugin :defaults)))
  (for i (if named 1 0) (length args)
    (def params (or (args i) {}))
    (assert (dictionary? params) "expected initial parameter dictionary")
    (eachp [key value] params
      (def p (daw/parameter (plugin :parameters) key))
      (put defaults (p :index) (plugin/value p value))))
  (def id (native/plugin plugin defaults (string (json/encode (plugin :product)))))
  (when named (native/key id (string id-or-path)))
  (put daw/nodes id (plugin :parameters))
  (put daw/products id (plugin :product))
  id)

(defn daw/track
  "Make a mixer lane with optional :name, :id, :effects [nodes...], :gain 0..4 and :pan -1..1."
  [source &opt options]
  (def id (native/track source options))
  (put daw/nodes id daw/mixer-parameters)
  id)

(defn daw/master
  "Make a master mixer with the same options as daw/track."
  [signal &opt options]
  (def id (native/master signal options))
  (put daw/nodes id daw/mixer-parameters)
  id)

(def daw/midi-event "(daw/midi-event node seconds [status data...]) Controller messages only." native/midi-event)
(def daw/midi "(daw/midi &opt id) Create a reusable MIDI stream." native/midi)
(def daw/midi-through "(daw/midi-through source target) Connect MIDI independently of audio." native/midi-through)
(def daw/midi-output "(daw/midi-output node) Keep a MIDI output outside the audio path." native/midi-output)
(def daw/through "(daw/through signal effect) Route audio through an effect and return its handle." native/through)
(def daw/output "(daw/output signal) Select the final audio output." native/output)

(defn daw/mix
  "Sum signals into a stereo mixer with optional :id, :gain and :pan. Reusing a signal shares its DSP state."
  [signals &opt options]
  (def id (native/mix signals options))
  (put daw/nodes id daw/mixer-parameters)
  id)

(defn daw/param
  "Set a parameter by keyword or index at time in seconds."
  [node time parameter value]
  (def p (daw/parameter (daw/info node) parameter))
  (native/param node time (p :index) (plugin/value p value)))

(def daw/note "(daw/note node seconds duration pitch &opt velocity channel) Duration in seconds. Defaults to velocity 100 and channel 0." native/note)
(def daw/end "(daw/end seconds &opt options) Seal an absolute timeline. Export with :format :float or :pcm16 and :normalize 0..1." native/end)

(defn- daw/check-command [command]
  (assert (indexed? command) "expected an event command")
  (def n (length command))
  (assert (case (get command 0)
    :note (<= 4 n 5)
    :param (= n 4)
    :midi (= n 3)
    false) "expected [:note node pitch velocity &opt channel], [:param node key value] or [:midi node bytes]"))

(defn daw/schedule
  "Emit a beat pattern at start seconds and bpm. Values are [:note node pitch velocity &opt channel], [:param node key value] or [:midi node bytes]."
  [start bpm pattern]
  (assert (and (number? start) (<= 0 start 3600)) "start must be between 0 and 3600 seconds")
  (assert (and (number? bpm) (= (- bpm bpm) 0) (> bpm 0)) "BPM must be finite and positive")
  (def sources (daw-pattern/streams pattern))
  (assert (pattern :length) "expected a finite phrase")
  (def unit (/ 60 bpm))
  (def end (+ start (* unit (pattern :length))))
  (assert (<= start end 3600) "pattern end must be within 3600 seconds")
  (loop [source :in sources [from to command] :in (source :events)]
    (def a (+ (source :offset) from))
    (def b (+ (source :offset) to))
    (daw/check-command command)
    (def time (+ start (* unit a)))
    (def until (+ start (* unit b)))
    (assert (<= 0 time until 3600) "event must be within 0..3600 seconds")
    (def [kind node key value channel] command)
    (case kind
      :note (do
        (assert (< a b) "note must have positive duration")
        (daw/note node time (- until time) key value (or channel 0)))
      :midi (do
        (assert (= a b) "MIDI controller must be a point event")
        (daw/midi-event node time key))
      :param (do
        (assert (= a b) "parameter must be a point event")
        (daw/param node time key value))
      (error "expected :note, :param or :midi command")))
  end)

(var- daw/bpm 120)
(defn daw/tempo
  "Set the score tempo in quarter notes per minute. Live revisions keep the current tempo."
  [bpm]
  (assert (and (plugin/finite? bpm) (> bpm 0)) "BPM must be finite and positive")
  (set daw/bpm bpm))

(defn daw/score
  "Prepare finite or repeating patterns. :duration bounds export in seconds; :quantum sets the update grid in beats."
  [pattern &opt options]
  (default options {})
  (assert (dictionary? options) "expected score options")
  (each key (keys options)
    (assert (find |(= key $) [:duration :quantum]) "unknown score option"))
  (def sources (daw-pattern/streams pattern))
  (def unit (/ 60 daw/bpm))
  (native/sequence daw/bpm (or (options :quantum) 4))
  (eachp [si source] sources
    (def period (* unit (or (source :period) 0)))
    (each [a b command] (source :events)
      (daw/check-command command)
      (def [kind node key value channel] command)
      (def start (* unit (+ (source :offset) a)))
      (def end (* unit (+ (source :offset) b)))
      (case kind
        :note (native/cue node start end period -1 key value si (or channel 0))
        :midi (native/cue node start end period -2 key 0 si)
        :param (do
          (assert (= a b) "parameter must be a point event")
          (def p (daw/parameter (daw/info node) key))
          (native/cue node start end period (p :index) (plugin/value p value) 0 si))
        (error "expected :note, :param or :midi"))))
  (native/seal (or (options :duration) (when (pattern :length) (* unit (pattern :length))))))
