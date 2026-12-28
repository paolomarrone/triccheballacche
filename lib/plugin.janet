# Common parameter metadata. Formats provide descriptions; scores never instantiate DSPs.
(defn plugin/finite? [x]
  (and (number? x) (= (- x x) 0)))

(defn plugin/in-range? [p value]
  (and (plugin/finite? value) (<= (p :min) value (p :max))
       (or (not (p :integer)) (= value (math/floor value)))))

(defn plugin/value [p value]
  (assert (and (= (p :direction) :input) (plugin/in-range? p value))
    (string "invalid value for " (p :name)))
  value)

(defn plugin/parameters [parameters]
  (assert (and (indexed? parameters) (<= (length parameters) host/max-params)) "too many or invalid parameters")
  (def ids @{})
  (freeze
    (seq [[i p] :pairs parameters]
      (def id (p :id))
      (assert (and (string? id) (> (length id) 0) (not (ids id))) "invalid or duplicate parameter ID")
      (put ids id true)
      (assert (or (= (p :direction) "input") (= (p :direction) "output")) "invalid parameter direction")
      (def row
        {:index i
         :native-id (or (p :nativeId) i)
         :automatable (not (= (p :automatable) false))
         :name (keyword id)
         :label (or (p :name) id)
         :unit (or (p :unit) "")
         :min (if (p :isBypass) 0 (p :minimum))
         :max (if (p :isBypass) 1 (p :maximum))
         :default (if (p :isBypass) 0 (or (p :initialValue) (p :defaultValue)))
         :integer (not (not (or (p :integer) (p :toggled) (p :isBypass))))
         :direction (keyword (p :direction))
         :map (keyword (or (p :map) "linear"))
         :scale-points (p :scalePoints)})
      (assert (and (plugin/finite? (row :min))
                   (plugin/finite? (row :max))
                   (plugin/in-range? row (row :default)))
        "invalid parameter range/default")
      row)))


(def- plugin/cache @{})
(def plugin/host-paths (if host/plugin-paths (json/decode host/plugin-paths true) {}))
(def plugin/formats [:perone :clap :lv2 :vst3])
(def- plugin/windows (or (= (os/which) :windows) (= (os/which) :mingw)))

# Keep older checkouts usable until the bundled DSP has been built.
(defn- plugin/extra-bundle [variable name id paths]
  (def binary? |(host/has-binary? (string $ "/" host/platform "/" id host/binary-suffix)))
  (or (os/getenv variable)
      (unless (binary? (string "plugins/" name "/build/plugin.perone"))
        (find binary? paths))))

(defn plugin/default-paths [format]
  (or (plugin/host-paths format)
    (distinct
      (if (= format :perone)
        [(or (os/getenv "BRICKWORKS_PERONE") "build/library/brickworks")
         (or (os/getenv "MDA_PERONE") "build/library/mda")
         ;(filter identity
           [(plugin/extra-bundle "ASID_PERONE" "asid" "asid" ["../asid/plugin/perone/build/asid.perone"])
            (plugin/extra-bundle "TIBIA_PERONE" "tibia" "tibia-test"
              ["deps/tibia/out/perone/c/build/tibia-test.perone" "../tibia/out/perone/c/build/tibia-test.perone"])])
         "plugins"]
        (do
          (def variable (case format :clap "CLAP_PATH" :lv2 "LV2_PATH" :vst3 "VST3_PATH" (error "unsupported plugin format")))
          (def custom (os/getenv variable))
          (def suffix (string format))
          (def separator (if plugin/windows ";" ":"))
          (def defaults (if plugin/windows
            [(if (= format :lv2) (string (or (os/getenv "APPDATA") "") "/LV2")
               (string (or (os/getenv "LOCALAPPDATA") "") "/Programs/Common/" (string/ascii-upper suffix)))
             (string (or (os/getenv "COMMONPROGRAMFILES") "C:/Program Files/Common Files") "/" (string/ascii-upper suffix))]
            [(string (or (os/getenv "HOME") "") "/." suffix)
             (string "/usr/local/lib/" suffix) (string "/usr/lib/" suffix)]))
          (def paths (filter |(> (length $) 0)
            (if (and (= format :lv2) custom) (string/split separator custom)
              (array/concat @[] (string/split separator (or custom "")) defaults))))
          (if (= format :lv2)
            (let [asid (or (os/getenv "ASID_LV2") (unless custom "../asid/plugin/lv2/build/asid.lv2"))]
              (if (and asid (os/stat asid)) [asid ;paths] paths))
            paths))))))

# Preferences contain only discovery paths; explicit score references are unchanged.
(defn plugin/check-paths [paths]
  (assert (dictionary? paths) "Plugin paths must be an object")
  (eachp [format roots] paths
    (assert (index-of format plugin/formats) "Unknown plugin format")
    (assert (and (indexed? roots) (<= (length roots) 64)) "Expected at most 64 paths per format")
    (each root roots
      (assert (and (string? root) (< 0 (length root) 4096)
                   (not (string/find "\0" root)) (not (string/find "\n" root))) "Invalid plugin path")))
  paths)

(defn plugin/settings []
  (def value (if (and host/settings-path (os/stat host/settings-path))
    (json/decode (slurp host/settings-path) true) @{}))
  (assert (dictionary? value) "Settings must be an object")
  (plugin/check-paths (get value :plugin-paths @{}))
  value)

(var- plugin/search-paths nil)
(defn plugin/paths [format]
  (unless plugin/search-paths (set plugin/search-paths (or ((plugin/settings) :plugin-paths) @{})))
  (or (plugin/search-paths format) (plugin/default-paths format)))

(defn plugin/expand-path [path]
  (def normalized (if plugin/windows (string/replace-all "\\" "/" path) path))
  (if (or (= normalized "~") (string/has-prefix? "~/" normalized))
    (string (or (when plugin/windows (os/getenv "USERPROFILE")) (os/getenv "HOME")
                (error "Home directory is not set")) (string/slice normalized 1)) normalized))

(defn- plugin/collect-files [files format path depth]
  (def expanded (plugin/expand-path path))
  (def root (if (= expanded "/") expanded (string/trimr expanded "/")))
  (def kind (os/stat root :mode))
  (def name (last (string/split "/" root)))
  (cond
    (and (> (length name) (+ 1 (length (string format))))
         (string/has-suffix? (string "." format) name)
         (case format :clap (= kind :file) :vst3 (or (= kind :file) (= kind :directory)) (= kind :directory)))
    (when (or (not= format :perone) (= :file (os/stat (string root "/product.json") :mode)))
      (array/push files root))
    (and (< depth 8) (= kind :directory))
    (each name (sort (os/dir root))
      (unless (string/has-prefix? "." name)
        (def path (string root "/" name))
        (when (or (not (= :directory (os/stat path :mode)))
                  (= :directory (os/lstat path :mode))
                  (string/has-suffix? (string "." format) name))
          (plugin/collect-files files format path (+ depth 1))))))
  files)

(defn plugin/files [format path &opt depth]
  (plugin/collect-files @[] format path (or depth 0)))

# Resolve distinct IDs against the same directory listing within a score evaluation.
(def- plugin/roots @{})
(defn- plugin/root-files [format path]
  (def key [format path])
  (or (plugin/roots key)
      (let [files (plugin/files format path)]
        (put plugin/roots key files)
        files)))

(defn plugin/sample-rate [description]
  (each p (get-in description [:product :parameters])
    (when (p :sampleRate)
      (each key [:minimum :maximum :defaultValue]
        (put p key (* (p key) host/sample-rate)))
      (eachp [label value] (or (p :scalePoints) {})
        (put (p :scalePoints) label (* value host/sample-rate)))))
  description)

(defn- plugin/describe [entry]
  (if (entry :error) entry
    (try
      (let [parameters (plugin/parameters (get-in entry [:product :parameters]))]
        (freeze (merge entry {:parameters parameters
          :defaults (map |(if (= ($ :direction) :input) ($ :default) nil) parameters)})))
      ([err] (merge entry {:error (string err)})))))

(def- plugin/descriptions @{})
(defn plugin/scan [format path]
  (def key [format path])
  (or (plugin/descriptions key)
    (let [entries
          (if (= format :perone)
            (let [entry (perone/read path)]
              [(if (host/has-binary? (entry :binary)) entry
                 (merge entry {:error (string "Missing DSP binary: " (entry :binary))}))])
            (map |(if ($ :error) $ (plugin/sample-rate $)) (json/decode (host/scan path) true)))
          descriptions (map plugin/describe entries)]
      (put plugin/descriptions key descriptions)
      descriptions)))

(defn plugin/find [format id]
  (assert (and (string? id) (> (length id) 0)) "plugin reference needs :id or :path")
  (var found nil)
  (var unavailable nil)
  (loop [root :in (plugin/paths format) :until found
         path :in (plugin/root-files format root) :until found]
    (try
      (when-let [entry (find |(= ($ :id) id) (plugin/scan format path))]
        (if (entry :error) (set unavailable (or unavailable entry)) (set found entry)))
      ([err] (eprint "Plugin: " path ": " err))))
  (or found unavailable (error (string "plugin not found: " id "; check Settings or the plugin search path"))))

(defn plugin/read [reference]
  (def ref (if (string? reference) {:format :perone :path reference} reference))
  (assert (dictionary? ref) "expected a plugin path or reference")
  (def {:format format :path path :id id} ref)
  (def key [format path id])
  (or (plugin/cache key)
    (do
      (assert (index-of format plugin/formats) "unsupported plugin format")
      (assert (or (nil? path) (string? path)) "plugin :path must be a string")
      (assert (or (nil? id) (and (string? id) (> (length id) 0))) "plugin :id must be a nonempty string")
      (def entry
        (if path
          (let [entries (plugin/scan format path)]
            (assert (or id (= 1 (length entries))) "bundle has multiple plugins; specify :id")
            (or (if id (find |(= ($ :id) id) entries) (entries 0))
                (error "plugin ID not found")))
          (plugin/find format id)))
      (assert (not (entry :error)) (string "plugin unavailable: " (entry :id) ": " (entry :error)))
      (assert (= (string format) (get-in entry [:product :format])) "plugin format does not match reference")
      (put plugin/cache key entry)
      entry)))
