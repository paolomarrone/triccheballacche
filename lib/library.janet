# The catalog uses the same descriptions as score preparation.
(def files @[])
(def plugins @[])
(def sources @[])
(def seen @{})

# Read declarations without importing or executing code from the project.
(defn declarations [module]
  (try (parse-all (if (= module "daw") host/daw-source (slurp (string "lib/" module ".janet"))))
    ([err] [])))

(defn reference [module]
  (def prefix (if (= module "daw") "" (string module "/")))
  (seq [form :in (declarations module) :when (tuple? form)
        :let [[kind name] form header (take-until tuple? form)
              args (get form (length header)) doc (find string? header)]
        :when (and (symbol? name) (not (index-of :private header))
                   (or (and (= kind 'defn) args)
                       (and (= kind 'def) (= 4 (length form)) doc (symbol? (form 3)))))]
    (if (= kind 'def) doc
      (string "(" prefix (string/join (map string [name ;args]) " ") ")"
              (if doc (string " " doc) "")))))

(defn sounds []
  (seq [form :in (declarations "sounds")
        :when (and (tuple? form) (= (first form) 'def) (symbol? (get form 1)) (tuple? (get form 2)))
        :let [[ref params] (form 2)]
        :when (and (dictionary? ref) (keyword? (ref :format)) (string? (ref :id))
                   (dictionary? params) (all keyword? (keys params)) (all plugin/finite? (values params)))]
    {:name (string (form 1)) :format (string (ref :format)) :id (ref :id) :params params}))

(defn inputs [entry]
  (seq [p :in (entry :parameters) :when (= (p :direction) :input)
        :let [raw (get-in entry [:product :parameters (p :index)])]
        :when (not (raw :hidden))]
    (def input @{:id (string (p :name)) :name (p :label)})
    (if (raw :sampleRate)
      (put input :sampleRate true)
      (do
        (put input :min (p :min))
        (put input :max (p :max))
        (put input :default (p :default))
        (when (not (empty? (or (p :scale-points) {}))) (put input :choices (p :scale-points)))))
    (when (p :integer) (put input :integer true))
    (unless (p :automatable) (put input :automatable false))
    (unless (empty? (p :unit)) (put input :unit (p :unit)))
    input))

# Inspect literal plugin calls, local references and sound presets without running a score.
(defn example-plugins [path presets]
  (def refs @{})
  (def required @[])
  (defn visit [form]
    (when (indexed? form)
      (case (first form)
        'quote nil
        'daw/plugin
          (each arg [(get form 1) (get form 2)]
            (def value (if (and (tuple? arg) (= (first arg) 'splice)) (get arg 1) arg))
            (def ref (if (symbol? value) (refs value) value))
            (when (and (dictionary? ref) (or (keyword? (ref :format)) (string? (ref :format))) (string? (ref :id)))
              (array/push required [(string (ref :format)) (ref :id)])))
        (each child form (visit child))))
    (when (dictionary? form) (eachp [_ child] form (visit child))))
  (each form (parse-all (slurp path))
    (when (tuple? form)
      (def [op name value] form)
      (when (and (= op 'def) (symbol? name) (dictionary? value)) (put refs name value))
      (when (and (= op 'import) (= (string name) "../lib/sounds"))
        (def options (table ;(slice form 2)))
        (def prefix (if-let [alias (options :as)] (string alias "/") (get options :prefix "sounds/")))
        (each preset presets (put refs (symbol prefix (preset :name)) preset)))
      (visit form)))
  (distinct required))

(defn examples [root presets]
  (when (= :directory (os/stat root :mode))
    (each name (sort (os/dir root))
      (unless (string/has-prefix? "." name)
        (def path (string root "/" name))
        (case (os/lstat path :mode)
          :directory (unless (= path "examples/sources") (examples path presets))
          :file (when (string/has-suffix? ".janet" name)
            # Web catalogs already validate examples by rendering them.
            (def file @{:path path})
            (unless host/plugin-paths
              (try (put file :plugins (example-plugins path presets))
                ([err] (put file :error (string err)))))
            (array/push files file)))))))

(defn inspect [format path]
  (def resolved (os/realpath path))
  (unless (seen resolved)
    (put seen resolved true)
    (try
      (each entry (plugin/scan format path)
        (array/push plugins {:format (string format) :path (if (= format :perone) path (entry :binary))
          :id (entry :id) :name (or (get-in entry [:product :name]) path)
          :inputs (unless (entry :error) (inputs entry))
          :binary (when (= format :perone) (entry :binary))
          :midi (>= (or (get-in entry [:layout :midi-bus]) -1) 0)
          :error (entry :error) :ui-error (entry :ui-error)
          :kind (unless (entry :error)
            (cond
              (= (get-in entry [:layout :output-channels]) 0) "MIDI"
              (> (get-in entry [:layout :input-channels]) 0) "Effect"
              "Instrument"))}))
      ([err] (array/push plugins {:format (string format) :path path :name path :error (string err)})))))

(defn catalog []
  (var settings-error nil)
  (def settings (try (plugin/settings) ([err] (set settings-error (string err)) @{})))
  (when host/settings-input
    (def paths (plugin/check-paths (json/decode host/settings-input true)))
    (put settings :plugin-paths paths)
    (host/save-settings (string (json/encode settings)))
    (set settings-error nil))
  (each format (if host/plugin-paths (keys plugin/host-paths) plugin/formats)
    (def defaults (plugin/default-paths format))
    (def paths (or (get-in settings [:plugin-paths format]) defaults))
    (def roots @[])
    (each path paths
      (def root @{:path path})
      (try
        (do
          (def expanded (plugin/expand-path path))
          (if (os/stat expanded)
            (do
              (def bundles (plugin/files format expanded))
              (each bundle bundles (inspect format bundle)))
            (put root :error "Not found")))
        ([err] (put root :error (string err))))
      (array/push roots root))
    (array/push sources {:format (string format) :paths paths :defaults defaults :roots roots}))
  (def presets (sounds))
  (examples "examples" presets)
  {:sources sources :settingsPath host/settings-path :settingsError settings-error :editable (not (not host/settings-path))
   :api (array/concat @[] (reference "daw") (reference "pattern") (reference "music"))
   :sounds presets :files files :plugins plugins
   :phrases {"drums" [0 2 1 4 0 0 1 3]
             "acid-bass" [36 36 48 43 34 36]
             "sub" [36 43 34 36]
             "slow-pad" [60 67 70 74]}})

(string (json/encode (try (catalog) ([err] {:error (string err)}))))
