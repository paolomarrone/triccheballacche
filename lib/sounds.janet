# A sound is a plugin reference and its initial parameters. Use (daw/plugin :id ;sound).
(def sub
  [{:format :perone :id "mda_dx10"}
   {:coarse 0.17 :fine 0.15 :decay 0.55 :release 0.26 :mod_init 0.12
    :mod_dec 0.28 :mod_sus 0 :mod_vel 0.4 :waveform 0.12}])

(def acid-bass
  [{:format :perone :id "bw_example_synth_mono"}
   {:volume 75 :vco1_wave 2 :vco1_pw 36 :vco2_wave 1 :vco2_level 23
    :vcf_cutoff 460 :vcf_resonance 33 :vcf_contour 52 :vcf_decay 155 :vcf_sustain 12
    :vca_attack 3 :vca_decay 160 :vca_sustain 54 :vca_release 40}])

(def soft-keys
  [{:format :perone :id "mda_epiano"}
   {:hardness 0.22 :treble_boost 0.38 :envelope_release 0.36 :overdrive 0.12}])

(def organ-stab
  [{:format :perone :id "mda_dx10"}
   {:attack 0.02 :decay 0.88 :release 0.23 :coarse 0.32 :fine 0.28 :mod_init 0.57
    :mod_dec 0.3 :mod_sus 0.12 :mod_vel 0.46 :mod_thru 0.74 :waveform 0.28}])

(def glass-bell
  [{:format :perone :id "mda_dx10"}
   {:attack 0 :decay 0.58 :release 0.58 :coarse 0.76 :fine 0 :mod_init 0.47
    :mod_dec 0.27 :mod_sus 0.05 :mod_rel 0.85 :mod_vel 0.57 :waveform 0.35}])

(def slow-pad
  [{:format :perone :id "mda_jx10"}
   {:osc_mix 0.42 :osc_tune 0.5 :osc_fine 0.38 :vcf_freq 0.47 :vcf_reso 0.22
    :vcf_att 0.45 :vcf_env 0.6 :env_att 0.36 :env_sus 0.88 :env_rel 0.65 :noise 0}])
