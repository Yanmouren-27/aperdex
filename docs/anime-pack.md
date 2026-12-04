# Anime & Illustration Search pack

- Upstream: **SmilingWolf / WD ViT Tagger v3** (Apache-2.0 per the model card).
- Pinned release artifacts: `https://huggingface.co/SmilingWolf/wd-vit-tagger-v3/tree/7f6b584d0bd3f55c4531f14ba3d4761b2bccdc0f`.
- The package downloads the ONNX export and matching label CSV from Hugging Face (with mirror fallback, verified by hardcoded SHA-256 and byte count). It is not redistributing the weights in the installer, app overlay, or source repository.
- The CPU model tags still images locally. It does not run on video frames, replace CLIP embeddings, or add visible user labels. Common Chinese terms map to model tags; not all labels have Chinese aliases. Character recognition depends on the upstream vocabulary and is not guaranteed. Age/content ratings are not added to the search index.
- Apache License 2.0: `https://www.apache.org/licenses/LICENSE-2.0`.
