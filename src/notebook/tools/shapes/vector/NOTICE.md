# Digit model · attribution

Training data from Alpaydin, E. & Alimoglu, F. (1996). [Pen-Based Recognition of Handwritten Digits](https://doi.org/10.24432/C5MG6K) [Dataset]. UCI Machine Learning Repository. [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/).

InkNote Studio uses the UNIPEN training split, reverses the vertical axis, resamples trajectories, adds geometric variation, synthetic digit trajectories and synthetic negative examples, and trains and quantizes a dense classifier. The generated weights in `weights.js` are distributed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The original samples are not bundled. See the [experiment](../../../../../scripts/recognition/README.md) for reproduction instructions.
