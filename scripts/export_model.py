"""Export static-shape Chinese-CLIP ONNX models and PyTorch reference outputs."""

from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image, ImageDraw
from transformers import ChineseCLIPModel, ChineseCLIPProcessor

MODEL_ID = "OFA-Sys/chinese-clip-vit-base-patch16"
MAX_TEXT_LEN = 52
ROOT_DIR = Path(__file__).resolve().parent.parent
MODELS_DIR = ROOT_DIR / "models"


class VisionEncoderWrapper(nn.Module):
    """Static-shape vision encoder outputting L2-normalized embeddings."""

    def __init__(self, model: ChineseCLIPModel) -> None:
        super().__init__()
        self.vision_model = model.vision_model
        self.visual_projection = model.visual_projection

    def forward(self, pixel_values: torch.Tensor) -> torch.Tensor:
        vision_outputs = self.vision_model(pixel_values=pixel_values)
        pooled = vision_outputs.pooler_output
        embeds = self.visual_projection(pooled)
        return F.normalize(embeds, p=2, dim=-1)


class TextEncoderWrapper(nn.Module):
    """Static-shape text encoder outputting L2-normalized embeddings."""

    def __init__(self, model: ChineseCLIPModel) -> None:
        super().__init__()
        self.text_model = model.text_model
        self.text_projection = model.text_projection

    def forward(
        self, input_ids: torch.Tensor, attention_mask: torch.Tensor
    ) -> torch.Tensor:
        text_outputs = self.text_model(
            input_ids=input_ids,
            attention_mask=attention_mask,
        )
        cls_token = text_outputs.last_hidden_state[:, 0, :]
        embeds = self.text_projection(cls_token)
        return F.normalize(embeds, p=2, dim=-1)


def make_test_images() -> list[tuple[str, Image.Image]]:
    """Create 3 distinct synthetic test images for sanity checking."""
    # 1. Red solid background
    img_red = Image.new("RGB", (320, 320), (220, 30, 30))

    # 2. Code-like dark terminal screenshot
    img_code = Image.new("RGB", (320, 320), (24, 28, 36))
    draw = ImageDraw.Draw(img_code)
    for y in range(24, 290, 22):
        w = 80 + ((y * 37) % 180)
        color = (120, 210, 140) if y % 44 == 0 else (180, 200, 230)
        draw.rectangle([28, y, 28 + w, y + 10], fill=color)

    # 3. Simple bar chart on white background
    img_chart = Image.new("RGB", (320, 320), (250, 250, 252))
    draw_c = ImageDraw.Draw(img_chart)
    draw_c.line([(40, 270), (280, 270)], fill=(40, 40, 40), width=3)
    draw_c.line([(40, 40), (40, 270)], fill=(40, 40, 40), width=3)
    bars = [
        (60, 170, (66, 133, 244)),
        (120, 110, (52, 168, 83)),
        (180, 75, (251, 188, 5)),
        (240, 140, (234, 67, 53)),
    ]
    for x, top, col in bars:
        draw_c.rectangle([x, top, x + 36, 268], fill=col)

    return [("red", img_red), ("code", img_code), ("chart", img_chart)]


def main() -> None:
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

    print(f"Loading {MODEL_ID} ...")
    model = ChineseCLIPModel.from_pretrained(MODEL_ID)
    processor = ChineseCLIPProcessor.from_pretrained(MODEL_ID)
    model.eval()

    # Save tokenizer.json for lightweight runtime usage without transformers
    tokenizer_path = MODELS_DIR / "tokenizer.json"
    processor.tokenizer.backend_tokenizer.save(str(tokenizer_path))
    print(f"Saved tokenizer to {tokenizer_path}")

    vision_wrapper = VisionEncoderWrapper(model).eval()
    text_wrapper = TextEncoderWrapper(model).eval()

    dummy_pixel = torch.randn(1, 3, 224, 224, dtype=torch.float32)
    dummy_ids = torch.ones(1, MAX_TEXT_LEN, dtype=torch.int64)
    dummy_mask = torch.ones(1, MAX_TEXT_LEN, dtype=torch.int64)

    vision_onnx = MODELS_DIR / "vision_encoder.onnx"
    text_onnx = MODELS_DIR / "text_encoder.onnx"

    print(f"Exporting static-shape {vision_onnx} ...")
    with torch.no_grad():
        torch.onnx.export(
            vision_wrapper,
            (dummy_pixel,),
            str(vision_onnx),
            input_names=["pixel_values"],
            output_names=["image_embeds"],
            opset_version=17,
            do_constant_folding=True,
            dynamo=False,
        )

        print(f"Exporting static-shape {text_onnx} ...")
        torch.onnx.export(
            text_wrapper,
            (dummy_ids, dummy_mask),
            str(text_onnx),
            input_names=["input_ids", "attention_mask"],
            output_names=["text_embeds"],
            opset_version=17,
            do_constant_folding=True,
            dynamo=False,
        )

    # Save PyTorch reference embeddings for accuracy verification
    test_imgs = make_test_images()
    queries = ["红色背景", "代码截图", "统计图表"]
    img_inputs = processor(images=[im for _, im in test_imgs], return_tensors="pt")
    txt_inputs = processor(
        text=queries,
        padding="max_length",
        truncation=True,
        max_length=MAX_TEXT_LEN,
        return_tensors="pt",
    )

    with torch.no_grad():
        ref_img_embeds = []
        for i in range(len(test_imgs)):
            emb = vision_wrapper(img_inputs["pixel_values"][i : i + 1]).cpu().numpy()
            ref_img_embeds.append(emb[0])
        ref_img_embeds_arr = np.stack(ref_img_embeds, axis=0)

        ref_txt_embeds = []
        for i in range(len(queries)):
            emb = (
                text_wrapper(
                    txt_inputs["input_ids"][i : i + 1],
                    txt_inputs["attention_mask"][i : i + 1],
                )
                .cpu()
                .numpy()
            )
            ref_txt_embeds.append(emb[0])
        ref_txt_embeds_arr = np.stack(ref_txt_embeds, axis=0)

    ref_path = MODELS_DIR / "reference_embeddings.npz"
    np.savez(
        ref_path,
        pixel_values=img_inputs["pixel_values"].cpu().numpy(),
        input_ids=txt_inputs["input_ids"].cpu().numpy(),
        attention_mask=txt_inputs["attention_mask"].cpu().numpy(),
        image_embeds=ref_img_embeds_arr,
        text_embeds=ref_txt_embeds_arr,
        image_names=np.array([name for name, _ in test_imgs]),
        queries=np.array(queries),
    )
    print(f"Saved PyTorch reference embeddings to {ref_path}")
    print("Export complete.")


if __name__ == "__main__":
    main()
