# Sutura — 144 BPM. A sung minor ninth passes from metal to keys to the foot.
(import ../lib/pattern :as p)
(import ../lib/sounds :as s)

(def synth-mono-ref {:format :perone :id "bw_example_synth_mono"})
(def shape-ref {:format :perone :id "shape"})
(def kit (daw/plugin :kit {:format :perone :id "drums"} {:seed 14411}))
(def piston (daw/plugin :piston synth-mono-ref
  {:volume 94 :vco1_wave 3 :vco2_wave 1 :vco2_coarse 1 :vco2_level 80 :vco3_wave 2 :vco3_coarse 2
   :vco3_pw 17 :vco3_level 65 :vcf_cutoff 1440 :vcf_contour 38 :vcf_decay 58 :vcf_sustain 0
   :vca_attack 2 :vca_decay 125 :vca_sustain 49 :vca_release 22}))
(def crush (daw/plugin :crush shape-ref {:drive 6.8 :level 0.85 :lowpass 0.46}))
(def sub (daw/plugin :sub synth-mono-ref
  {:volume 88 :vco1_wave 3 :vco2_wave 2 :vco2_pw 27 :vco2_level 37 :portamento 72
   :vcf_cutoff 320 :vcf_contour 18 :vcf_decay 110 :vcf_sustain 0
   :vca_attack 8 :vca_decay 260 :vca_sustain 76 :vca_release 48}))
(def reed (daw/plugin :reed synth-mono-ref
  {:volume 83 :vco1_wave 1 :vco2_wave 2 :vco2_pw 34 :vco2_fine 7 :vco2_level 29
   :noise_level 14 :vcf_cutoff 7100 :portamento 61
   :vca_attack 13 :vca_decay 180 :vca_sustain 72 :vca_release 81}))
(def iron (daw/plugin :iron {:format :perone :id "mda_dx10"}
  {:attack 0 :decay 0.32 :release 0.31 :coarse 0.82 :fine 0.43
   :mod_init 0.89 :mod_dec 0.22 :mod_sus 0.06 :mod_thru 0.60 :waveform 0.39}))
(def edge (daw/plugin :edge shape-ref {:drive 1}))
(def wire (daw/plugin :wire {:format :perone :id "bw_example_fx_comb"}
  {:blend 0.76 :ff_delay 3.7 :ff 0.39 :fb_delay 7.3 :fb 0.65}))
(def choir (daw/plugin :choir ;s/slow-pad))
(def tines (daw/plugin :tines ;s/soft-keys))
(def wobble (daw/plugin :wobble {:format :perone :id "bw_example_fx_vibrato"} {:rate 2.2 :amount 0.18}))
(def room (daw/plugin :room {:format :perone :id "bw_example_fx_reverb"} {:predelay 31 :damping 3700 :decay 58 :wet 25}))

# Both resonances hear the same reed. Moving them independently articulates the vowels.
(defn formant [key hz q level]
  (daw/through reed (daw/plugin key {:format :perone :id "bw_example_fx_mm2"} {:in 0 :bp level :cutoff hz :q q})))
(def jaw (formant :jaw 320 5 0.66))
(def tongue (formant :tongue 850 7 0.51))
(def voice (daw/track (daw/mix [jaw tongue] {:id :mouth})
  {:name "Mouth" :gain 0.82 :effects [room]}))
(def metal (daw/track iron {:name "Sheet metal" :gain 0.83 :effects [edge wire]}))
(def air (daw/track choir {:name "Choir" :gain 0.52 :pan -0.15}))
(def sum (daw/mix [(daw/track kit {:name "Skin" :gain 0.83})
                   (daw/track piston {:name "Piston" :gain 0.71 :effects [crush]})
                   (daw/track sub {:name "Tendon" :gain 0.72})
                   (daw/track tines {:name "Bent tines" :gain 0.80 :pan 0.30 :effects [wobble]})
                   voice metal air] {:id :sum}))
(daw/output (daw/through sum (daw/plugin :saturation shape-ref {:drive 1.24 :level 0.77})))
(daw/tempo 144)

(defn line [node span root notes]
  (p/events span (seq [[t gate interval velocity] :in notes :when (< t span)]
    [t (min span (+ t gate)) [:note node (+ root interval) velocity]])))
(def drum-notes {:kick 0 :snare 1 :hat 2 :crash 4 :high-tom 5})
(defn hits [span drum strokes]
  (p/events span (seq [[t vel] :in strokes :when (< t span)]
    [t (min span (+ t 0.02)) [:note kit (drum-notes drum) vel]])))

(defn controls [span points]
  (p/events span (seq [[t node key value] :in points] [t t [:param node key value]])))

(def vowels {:u [320 850] :o [505 900] :a [780 1310] :e [480 1980] :i [300 2430]})
(defn mouth [span root syllables]
  (def events @[])
  (each [t gate interval from to vel] syllables
    (when (< t span)
      (def end (min span (+ t gate)))
      (array/push events [t end [:note reed (+ root interval) vel]])
      (for i 0 9
        (def x (/ i 8))
        (def at (+ t (* x 0.86 (- end t))))
        (eachp [j band] [jaw tongue]
          (def start ((vowels from) j))
          (def hz (* start (math/pow (/ ((vowels to) j) start) x)))
          (array/push events [at at [:param band :cutoff hz]])))))
  (p/events span events))

# A minor ninth up, a semitone down. The answer keeps the intervals and loses its downbeat.
(def call [[0.08 0.67 0 :u :a 105] [0.83 0.22 13 :a :i 103]
           [1.12 0.82 12 :i :e 101] [2.83 0.60 7 :o :u 90]])
(def answer [[0.72 0.20 0 :o :a 97] [1.04 0.48 13 :i :e 102]
             [1.75 0.16 12 :e :i 89] [2.48 1.16 3 :a :u 106]])
(def rip [[0.25 0.13 12 :i :a 97] [0.55 0.14 0 :u :a 96] [1.53 0.3 13 :i :o 110]
          [2.24 0.14 12 :e :i 92] [2.56 0.12 12 :i :e 79] [3.04 0.84 -5 :a :u 107]])
(def hymn [[0.12 1.46 0 :u :a 104] [1.8 0.54 13 :a :i 95] [2.5 1.4 12 :i :o 99]])
(def stride [[0.32 0.52 0 120] [1.10 0.17 12 86] [1.58 0.31 0 110]
             [2.36 0.56 7 104] [3.22 0.20 1 98] [3.56 0.40 0 112]])
(def drag [[0.15 0.86 0 116] [1.23 0.32 12 105] [2.18 0.71 -2 117]
           [3.10 0.21 1 102] [3.68 0.30 0 119]])
(def straight [[0 126] [1 107] [2 121] [3 109]])
(def broken [[0 125] [0.75 84] [1.52 118] [2.72 121] [3.55 98]])
(def split [[0 126] [0.80 94] [1.50 119] [2.27 86] [3.25 123] [4 111]])
(def shards [[0.50 0.10 19 96] [1.77 0.08 6 80] [2.5 0.22 12 106] [3.79 0.09 1 76]])
(def ratchet [[0.25 0.07 12 107] [0.75 0.09 18 88] [1.51 0.1 6 107]
              [2.50 0.08 19 104] [2.86 0.06 12 90] [3.10 0.05 6 84] [3.26 0.04 1 77]
              [3.37 0.04 0 70] [4.25 0.1 -5 102]])
(def wind-up [[0 0.35 -12 107] [1 0.28 -5 88] [1.80 0.22 0 93] [2.44 0.16 6 98]
              [2.95 0.12 7 100] [3.36 0.10 12 103] [3.69 0.08 13 106]
              [3.95 0.06 18 109] [4.16 0.05 19 112] [4.33 0.08 24 118]])
(def hats-a [[0.51 82] [1.52 64] [2.27 46] [2.52 86] [3.52 63]])
(def hats-b [[0.51 66] [1.27 53] [1.52 77] [2.52 70] [3.78 60]])

# In the second bar the metal takes the voice's minor ninth. The mouth answers from below.
(def opening
  (p/parallel [
    (p/serial [(mouth 4 53 call)
               (mouth 4 53 [[1.58 0.18 -5 :o :a 105] [1.87 0.14 -4 :a :i 99]
                            [2.14 0.66 0 :i :u 111]])])
    (line iron 8 65 [[2.04 0.16 0 116] [2.40 0.10 13 105] [2.59 0.14 12 112]
                     [4.03 0.27 0 122] [4.63 0.13 13 115] [4.94 0.41 12 119]])
    (line sub 8 29 [[1.48 0.28 12 105] [2.90 0.83 0 118] [4.46 0.60 0 115]
                    [5.55 0.20 7 110] [6.82 0.58 -2 117] [7.65 0.24 1 101]])
    (hits 8 :kick [[0.76 119] [2.76 114] [4 125] [5.51 98] [6.76 119]])
    (hits 8 :snare [[3.52 91] [5.03 110] [7.03 118]])
    (hits 8 :high-tom [[7.39 90] [7.66 103] [7.84 85]])
    (controls 8 [[0 edge :drive 2.8] [0 metal :pan -0.44]
                 [4 metal :pan 0.44]])]))

# The distorted tail carries the tune. Each strike bends down into its bass note.
(defn hammer [span root strokes]
  (def events @[])
  (each [t gate interval] strokes
    (array/push events [t t [:param piston :volume (if (< gate 0.24) 78 94)]])
    (array/push events [t (+ t gate) [:note piston (+ root 7 interval) 124]])
    (each [offset bend] [[0 127] [0.018 105] [0.044 83] [0.085 61] [0.15 40] [0.23 27]]
      (def at (+ t (* offset (min 1 (/ gate 0.26)))))
      (array/push events [at at [:midi piston [0xe0 0 bend]]])))
  (p/events span events))

(def stomp [[0 0.58 0] [1 0.27 0] [1.50 0.16 7] [2 0.64 0] [3 0.30 1] [3.50 0.31 0]])
(def lurch [[0 0.90 0] [1.50 0.47 0] [2.75 0.18 12] [3 0.60 -2]])
(def double [[0 0.32 0] [0.50 0.21 0] [1 0.55 0] [2 0.31 1] [2.50 0.22 1]
             [3 0.25 0] [3.50 0.15 7] [3.75 0.15 0]])
(def bark [[0.75 0.10 0 :u :a 116] [1.18 0.12 13 :i :a 121] [1.41 0.09 12 :a :i 108]
           [2.70 0.27 -5 :a :o 114] [3.28 0.11 0 :o :a 120]])
(def bite [[0.46 0.12 13 :a :i 117] [0.70 0.10 12 :i :e 112] [1.75 0.35 0 :e :a 114]
           [2.60 0.10 0 :u :a 110] [2.83 0.10 0 :u :a 110] [3.50 0.22 -5 :a :u 118]])

(defn rupture [i]
  (def half? (<= 4 i 7))
  (def root (+ 29 ([0 0 1 -2] (% i 4))))
  (def feet (cond
    (= i 11) [[0 0.24 0] [0.50 0.14 0] [0.75 0.13 7] [1 0.26 0]
              [1.5 0.15 0] [1.75 0.14 12] [2 1.65 0]]
    half? lurch
    (or (>= i 8) (= i 3)) double
    stomp))
  (def snares (if half? [[1.94 68] [2 127] [3.77 90]]
                  [[0.955 62] [1 125] [2.83 71] [3 121]]))
  (p/parallel [
    (hammer 4 root feet)
    (hits 4 :snare snares)
    (hits 4 :high-tom (if half? [[2 114]] [[1 98] [3 104]]))
    (hits 4 :hat (if half? hats-b hats-a))
    (hits 4 :crash (if (or (= i 0) (= i 8)) [[0 95]] []))
    (line sub 4 (+ root 12)
      (if half? [[0.98 0.36 0 117] [2.26 0.40 6 115] [3.68 0.25 1 118]]
          [[0.61 0.26 0 116] [1.75 0.18 13 113] [2.66 0.21 12 117] [3.34 0.12 0 112]]))
    (mouth 4 (+ root 24) (cond (= i 11) [[0.12 1.45 13 :i :a 119] [2 0.84 0 :a :u 115]]
                               half? (if (even? i) call bark) (odd? i) bite bark))
    (line iron 4 (+ root 24)
      (if (odd? i) [[0.48 0.16 7 118] [1.77 0.15 13 115] [2.54 0.23 6 124] [3.75 0.10 0 109]]
          [[0.02 0.31 0 125] [1.50 0.14 1 118] [2.27 0.19 6 121] [3.50 0.11 0 114]]))
    (line iron 4 (+ root 36) (if half? [[2 0.56 6 117]] [[1.50 0.13 7 116] [3.50 0.12 1 111]]))
    (controls 4 [[0 reed :portamento 18] [0 reed :vca_release 16]
                 [0 room :wet (if half? 11 3)] [0 edge :drive (if half? 3.6 5)]
                 [0 sub :vcf_cutoff (if half? 1850 2600)]
                 [0 wire :fb_delay (if (odd? i) 4.8 2.9)]
                 [0 metal :pan -0.36] [2 metal :pan 0.40]])]))

(defn bar [part i]
  (def split? (= part :split))
  (def hymn? (= part :hymn))
  (def span (if split? (if (even? i) 3.5 4.5) 4))
  (def root (+ 29 ([0 0 -2 1 0 3 1 -2] (% i 8))))
  (def seam? (and split? (= i 7)))
  (def breath? (and hymn? (= i 5)))
  (def feet (cond
    breath? []
    hymn? (if (odd? i) [[3.5 82]] [])
    split? split
    (= 0 (% i 3)) straight
    broken))
  (def syllables (cond
    hymn? (if (even? i) hymn [[0.16 2.64 7 :o :i 94]])
    split? (if (even? i) rip answer)
    (= 0 (% i 4)) call
    (= 2 (% i 4)) answer
    []))
  (def backbeat (cond
    breath? []
    hymn? [[2.03 77]]
    split? [[1.26 112] [2.81 66] [3.76 115]]
    (odd? i) [[1.03 102] [2.87 58] [3.04 117]]
    [[1.03 114] [3.04 108]]))
  (def bassline (cond
    hymn? (if (even? i) [[0.4 2.85 0 112]] [])
    (or split? (even? i)) drag
    stride))
  (def strikes (cond
    seam? wind-up
    breath? []
    hymn? (if (odd? i) [[3.51 0.26 7 100]] [])
    (or split? (= 3 (% i 4))) ratchet
    shards))
  (p/parallel [
    (hits span :kick feet)
    (hits span :snare backbeat)
    (hits span :hat (cond hymn? [] (odd? i) hats-b hats-a))
    (line sub span root bassline)
    (mouth span (+ 24 root) syllables)
    (line iron span (+ root 36) strikes)
    (controls span [[0 metal :pan (if (odd? i) 0.44 -0.36)]
                    [0 wire :fb_delay (if split? (if (odd? i) 3.4 11.6) 7.3)]
                    [0 reed :portamento 61] [0 reed :vca_release 81]
                    [0 edge :drive 1]
                    [0 room :wet (if hymn? 48 19)]
                    [0 sub :vcf_cutoff (if split? 540 320)]])
    (line tines span 65 (cond (and hymn? (= i 1)) [[2.67 1.2 1 98]]
                              breath? [[1.10 1.5 0 106] [2.81 0.29 -12 96]] []))
    (line choir span 0
      (if hymn?
        (seq [pitch :in ([[53 60 66] [53 59 65] [51 59 65] [54 60 67] [53 61 67] [56 60 66]] i)]
          [0.18 (if breath? 1.75 3.35) pitch 87]) []))]))

# One melody between two players. The reply moves closer until they strike together.
(defn relay [span root lag points]
  (p/parallel [
    (line iron span (+ root 24)
      (seq [[i [t pitch]] :pairs points :when (even? i)] [t 0.18 pitch 112]))
    (line tines span (+ root 24)
      (seq [[i [t pitch]] :pairs points :when (odd? i)] [t 0.68 pitch 116]))
    (mouth span (+ root 24)
      (seq [[i [t pitch]] :pairs points :when (= 1 (% i 3))]
        [(+ t lag) 0.41 (- 12 pitch) :e :u 104]))
    (line sub span root (seq [[i [t pitch]] :pairs points :when (= 0 (% i 3))]
      [(+ t (* 0.5 lag)) (if (zero? i) 1.8 0.46) pitch 113]))
    (hits span :snare [[(- span 2) 102] [(- span 1.84) 62]])
    (hits span :hat (seq [[i [t _]] :pairs points :when (odd? i)] [(+ t 0.33) 79]))
    (controls span [[0 room :wet 32] [0 edge :drive 1.6]
                    [0 metal :pan -0.50] [0 sub :vcf_cutoff 840]
                    [0 wire :fb_delay (+ 4 (* 5 lag))]
                    [0 tines :hardness 0.71]])]))

(def crossings (p/serial [
  (relay 11 29 1.5 [[0.38 0] [1.12 13] [1.48 12] [3.75 7] [5.50 0] [6.25 1] [8.75 -1] [10 6]])
  (relay 13 27 1 [[0 7] [1.5 0] [2.25 13] [2.63 12] [4.5 6] [7 5] [8.5 -1] [10.25 12] [12 11]])
  (relay 9 35 0.5 [[0.5 0] [1.25 -1] [1.63 -13] [3 6] [4.5 5] [5.25 -7] [6.5 0] [7.25 11] [8 10]])
  (relay 15 32 0 [[0 1] [0.75 0] [2.25 12] [3.75 13] [4 12] [6 7] [7.5 6] [9.25 -6]
                  [10.75 -5] [12 7] [13 6] [14.5 5]])]))

# The bass takes the leap in slow motion. Common tones change hands across the chords.
(defn glass [span bass chord top roll vowel]
  (def rolled (if (< roll 0) (reverse chord) chord))
  (p/parallel [
    (line sub span 0 [[0 (* span 0.76) bass 115]])
    (line choir span 0 (seq [pitch :in chord] [0.22 (- span 0.45) pitch 92]))
    (line tines span 0 (seq [[i pitch] :pairs rolled]
      [(+ 0.50 (* i (math/abs roll))) (* span 0.51) pitch 114]))
    (line iron span 0 [[(- span 1.5) 0.23 (- top 12) 105] [(- span 0.38) 0.18 top 84]])
    (mouth span 0 [[(* span 0.42) (* span 0.51) top :u vowel 104]])
    (hits span :kick [[0 96] [(- span 2.50) 82]])
    (controls span [[0 sub :vcf_cutoff 430] [0 reed :portamento 145]
                    [0 reed :vca_release 170] [0 room :wet 47]
                    [0 wobble :amount (+ 0.18 (math/abs roll))]])]))

(def chorale (p/serial [
  (glass 9 29 [53 60 66] 65 0.75 :a)
  (glass 7 42 [54 58 65] 60 -0.35 :o)
  (glass 10 41 [53 59 64] 66 0.18 :i)
  (glass 8 36 [52 59 67] 69 -0.62 :e)
  (glass 7 35 [51 60 67] 70 0.12 :a)
  (glass 8 28 [52 58 65] 71 -0.82 :i)
  (glass 11 29 [53 59 66] 72 0.95 :u)]))

# The falling spacing is continuous across the handover from piano to metal to skin.
(defn strike-time [i]
  (def x (/ i 54))
  (* 60 x (- 1.73 (* 0.73 x))))
(def fall [0 13 12 7 6 -1 5])
(def acceleration
  (p/parallel [
    (line tines 60 53 (seq [i :range [0 37]]
      [(strike-time i) (* 0.57 (- (strike-time (+ i 1)) (strike-time i)))
       (fall (% i 7)) (- 119 (max 0 (- i 18)))]))
    (line iron 60 53 (seq [i :range [12 54] :when (or (>= i 31) (even? i))]
      [(strike-time i) 0.18 (+ (fall (% (+ i 3) 7)) (if (>= i 38) 12 0)) (+ 78 (min i 42))]))
    (hits 60 :high-tom (seq [i :range [26 54] :when (odd? i)] [(strike-time i) (+ 48 i)]))
    (hammer 60 29 (seq [i :range [38 54] :when (or (even? i) (> i 48))]
      [(strike-time i) 0.19 (if (odd? i) 1 0)]))
    (line sub 60 29 [[0.25 5 0 118] [7 1.5 13 111] [10.5 5.2 12 115] [18 3.4 7 117]
                     [23 6.7 6 112] [32.5 4 -1 116] [40 6 -5 116] [48.75 3 2 118] [55 3.6 1 120]])
    (mouth 60 53 [[4 2.8 12 :i :u 106] [14.5 3.5 7 :u :o 99] [27 3.4 1 :o :e 108]
                  [36 2.6 0 :e :i 111] [46.5 1.20 -6 :i :a 114] [56.75 1.70 -5 :a :o 121]])
    (hits 60 :snare [[11.75 85] [23 100] [33 88] [41 107] [47 111] [51 113] [55 118] [58 122]])
    (p/curve 60 96 |[:param wobble :amount (+ 0.08 (* 1.8 $ $))])
    (p/curve 60 96 |[:param wire :fb_delay (+ 2.5 (* 15 (- 1 $) (- 1 $)))])
    (p/curve 60 96 |[:param edge :drive (+ 1.2 (* 3.5 $))])]))

# The kick carries the melody. The bass answers in the gaps, while the snare keeps its own meter.
(defn impact [span root feet snares syllables voicing]
  (def descending (reverse voicing))
  (def strokes (seq [[i [t pitch]] :pairs feet]
    (def next-t (get-in feet [(+ i 1) 0] span))
    [t (min 0.9 (* 0.65 (- next-t t))) pitch]))
  (p/parallel [
    (hammer span root strokes)
    (line sub span root (seq [[t gate pitch] :in strokes :when (> gate 0.45)]
      [(+ t gate 0.04) (min 0.43 (* 0.45 gate)) (- 12 pitch) 116]))
    (mouth span (+ root 24) syllables)
    (hits span :snare (seq [[i t] :pairs snares] [t (if (even? i) 124 98)]))
    (hits span :hat (seq [[i [t pitch]] :pairs feet]
      [(+ t (if (even? i) 0.51 0.23)) (if (zero? pitch) 79 97)]))
    (line iron span (+ root 36) (seq [[i t] :pairs snares]
      [(+ t 0.14) 0.11 (descending (% i (length descending))) 114]))
    (line tines span (+ root 24) (seq [[i t] :pairs snares :when (even? i) pitch :in voicing]
      [t (if (zero? i) 0.86 0.25) pitch 112]))
    (controls span [[0 sub :vcf_cutoff 1820] [0 room :wet 8]
                    [0 wobble :amount 0.21] [0 edge :drive 3.1]
                    [0 reed :vca_release 31] [0 reed :portamento 28]])]))

(def collision (p/serial [
  (impact 12 29 [[0 0] [1 0] [2 13] [2.75 12] [4 0] [5 7] [6 0] [7 1] [8 0] [9.5 6] [11 7]]
    [1 3 5.75 7 9 11.5] [[3.5 0.6 0 :u :a 116] [7.3 1.4 13 :i :u 117]] [0 7 13])
  (impact 12 28 [[0 1] [1.5 1] [2 7] [3 6] [4.5 0] [5.25 12] [6 11] [8 0] [9 0] [10 6] [11.5 5]]
    [2 4.25 6.75 8.5 10.75] [[0.5 0.4 1 :e :a 114] [3.75 0.6 12 :i :o 112] [9 2 6 :a :u 119]] [1 8 12])
  (impact 9 32 [[0 0] [1.5 13] [2.25 12] [3 0] [4.5 7] [6 6] [7.5 -1] [8.25 0]]
    [2.92 3 5.92 6 8.5] [[0.22 1.8 7 :u :i 115] [4 1.6 6 :i :e 112]] [-1 5 12])
  # For eleven beats the kick hangs where the voice was. The keys play its missing attacks.
  (p/parallel [
    (hammer 11 31 [[0 2.8 13] [5 2.3 12] [10.5 0.2 0]])
    (line sub 11 31 [[1.50 0.27 0 117] [2.50 0.17 6 110] [3.50 0.69 -1 119]
                     [6.25 0.28 0 113] [7 0.39 12 114] [9.25 0.5 1 118]])
    (line tines 11 55 [[0.5 0.15 7 118] [1.5 0.25 6 112] [2 0.17 0 121] [3.5 0.38 -1 117]
                       [5.5 0.21 0 116] [6 0.19 12 113] [7 0.5 13 123] [7.5 0.19 12 106]
                       [8.5 0.25 7 110] [9.5 0.20 6 114] [10 0.14 0 120]])
    (line choir 11 0 [[0 8.4 66 98] [2.5 5.9 59 97] [5 3.4 53 99]])
    (mouth 11 55 [[3.75 2.9 0 :e :o 116] [8.45 0.65 -5 :o :u 107]])
    (hits 11 :snare [[8.5 124] [10.25 73] [10.5 91] [10.75 110]])
    (p/curve 9 40 |[:param wobble :amount (+ 0.2 (* 1.75 $))])])
  (impact 13 27 [[0 0] [1 0] [2 7] [3 0] [3.5 1] [4.25 6] [5 0] [6 7] [7 13] [8 12] [9.5 0] [11 7] [12.5 6]]
    [1 3.5 6 8.5 11 12.75] [[0.24 0.2 13 :i :a 115] [0.61 0.3 12 :a :o 119] [5.1 2.75 6 :u :i 116]
                           [10.3 0.80 -1 :i :a 122]] [0 6 13])
  (impact 15 30 [[0 0] [0.5 0] [1 12] [2 0] [3 7] [4 6] [5.5 0] [6.25 1] [7 0] [8.5 13] [9 12]
                 [10 0] [11 1] [12 0] [12.75 7] [13.5 1] [14.25 0]]
    [1.75 4.25 6.75 9.25 11.75 14.25] [[2.8 1.2 7 :a :e 116] [6.9 1.7 6 :e :i 121]
                                        [11.5 2.6 1 :i :a 119]] [-2 5 12])
  (impact 14 29 [[0 13] [1 12] [2.5 7] [3.25 6] [4 5] [5 1] [6 0] [7.5 -1] [8 0] [10 0] [12 0] [13.5 0]]
    [1 3.5 6 8 10 12] [[0 2.4 13 :a :u 121] [3 1.8 7 :u :e 117] [6.2 1.6 1 :e :i 116]
                     [9 2.8 0 :i :a 120]] [0 1 12])
  (impact 10 29 [[0 0] [1 0] [2 0] [3.5 0] [5.5 0] [8 0]]
    [0 2 3.5 5.5 8] [[0 0.8 0 :a :o 119] [3.5 0.65 0 :o :u 114] [8 1.4 0 :u :a 121]] [0 12 24])]))

# The opening's three successive pitches can finally ring together.
(def coda (p/parallel [
  (line tines 36 53 [[0 4 13 121] [1.25 7 12 106] [3.5 8 0 119] [9 5 -5 94] [12.5 4 7 103]
                     [16.75 6 12 108] [20 4.5 13 101] [24 6.5 0 119] [24.12 5 12 107] [24.24 3 13 100]])
  (line choir 36 53 [[0 12 0 95] [1.5 7 13 84] [4 12 7 91] [10.5 13 6 89] [15 13 0 92] [17 8 12 85]])
  (mouth 36 53 [[2 3 13 :i :e 112] [6 3.8 12 :e :o 104] [14.5 5 7 :o :a 104] [24.3 5 0 :a :u 102]])
  (line sub 36 29 [[0.5 5 13 117] [7 4 12 114] [14.5 4.2 7 112] [22 1.3 1 98] [24 6 0 114]])
  (line iron 36 65 [[10.25 0.18 1 111] [18.75 0.14 0 101] [26.5 0.16 -5 89] [31.25 0.23 -12 97]])
  (hits 36 :kick [[0 116] [7 102] [14.5 96] [24 89]])
  (controls 36 [[0 sub :vcf_cutoff 295] [0 room :wet 40]
                [0 edge :drive 1] [0 wire :fb_delay 9]
                [0 reed :vca_release 130]])
  (p/curve 31 80 |[:param wobble :amount (* 1.35 (- 1 $) (- 1 $))])]))

(def first-sections [[:stride 4] [:rupture 1] [:split 8] [:hymn 6] [:rupture 12]])
(def first-bars (seq [[part count] :in first-sections i :range [0 count]]
  (if (= part :rupture) (rupture i) (bar part i))))

(daw/score (p/serial [opening ;first-bars crossings chorale acceleration collision coda]))
