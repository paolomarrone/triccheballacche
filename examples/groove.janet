# Press Play, move a kick or change a bass note, then press ↻ to hear it on the next bar.
(import ../lib/pattern :as p)
(import ../lib/sounds :as s)

(def kick [0 1.75 2.5])
(def bassline [36 nil 36 48 nil 43 46 nil])
(def transpose [0 5 -4 -5])
(def chords [[63 67 70 74] [63 67 69 72] [63 67 70 72] [62 65 68 71]])

(def kit (daw/plugin :kit {:format :perone :id "drums"} {:seed 11607}))
(def bass (daw/plugin :bass ;s/acid-bass))
(def keys (daw/plugin :keys ;s/organ-stab))
(daw/output (daw/mix [(daw/track kit {:name "Drums" :gain 0.72})
                      (daw/track bass {:name "Bass" :gain 0.57})
                      (daw/track keys {:name "Organ" :gain 0.34 :pan 0.16})] {:id :out}))
(daw/tempo 116)

(defn hits [node pitch beats gate velocity]
  (p/events 4 (seq [t :in beats] [t (+ t gate) [:note node pitch velocity]])))

(defn bar [i]
  (p/parallel
    [(hits kit 0 kick 0.1 118)
     (hits kit 1 [1.02 3.02] 0.1 112) # backbeat
     (hits kit 1 (if (= i 3) [2.78 3.78] [2.78]) 0.1 43) # ghost notes
     (hits kit 2 [0.26 1.26 2.26 3.26] 0.08 47)
     (hits kit 2 [0.53 1.53 2.53] 0.08 86)
     (hits kit 3 [3.53] 0.12 66)
     (p/map |[:note bass (+ $ (transpose i)) 103] (p/steps 0.5 bassline))
     ;(seq [pitch :in (chords i)]
        (hits keys pitch (if (odd? i) [0.76 2.26 3.52] [0.53 1.76 3.26]) 0.19 91))]))

(daw/score (p/loop (p/serial (seq [i :range [0 4]] (bar i)))))
