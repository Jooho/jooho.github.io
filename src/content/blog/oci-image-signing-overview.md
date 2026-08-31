---
title: "Signing and verifying OCI images, starting with kernel caches"
description: "Why image signing matters, what cosign is and how a signature actually works, and how you choose a trust model - an overview built around kernel cache images."
pubDate: 2026-08-30
tags: ["oci-signing", "cosign", "security"]
series: "OCI Image Signing"
seriesOrder: 0
lang: en
translationKey: oci-image-signing
---

Container images get pulled onto nodes and **executed**. If an image can be tampered with along the way, or swapped for a different one, that is unknown code running in your cluster. So before a node trusts an image and uses it, it needs to be able to confirm "is this genuine, and unchanged since it was built?"

This series is about **signing** an image when it is built and **verifying** it before it is used. Here is the big picture.

![The big picture of signing and verifying](/blog/oci-signing/overview-en.svg)

The examples use kernel cache images - images that carry precompiled GPU kernels and get mounted into serving pods - but **a kernel cache is just an ordinary OCI image**. Everything here applies to any container image the same way.

## Why sign and verify

Kernel cache images run on the GPU, so a tampered image can mean arbitrary code on the node. And because these images are built inside the cluster and shared across many nodes, each node needs to check authenticity before it trusts one.

That gives us two moments:

- **Sign**: right after the image is built, a trusted party stamps it - "I made this" - cryptographically.
- **Verify**: right before a node consumes the image (mount/extract), it checks that stamp, and if it passes, pins the image by digest.

## Do we have to build all this ourselves? - cosign

Rolling your own would mean defining a payload format, signing it with a key, storing the result somewhere in the registry, and then finding and re-checking it on the verify side... quite a bit of work. Happily, **there is already a project for exactly this: cosign.**

**cosign** is the signing tool (CLI + Go SDK) from the [Sigstore](https://www.sigstore.dev/) project, and it is the de facto standard for signing container images today. Its key idea is to **store the signature next to the image, in the OCI registry itself**. No separate signing server or infrastructure - if you have a registry, you can add signing and verification in CI, in a controller, or on a node.

So we use cosign instead of building from scratch. But what does it actually mean for cosign to "sign" an image? To see that, we first need to know what an OCI image looks like.

## First, what does an OCI image look like

A container image is not a single file. A **manifest** (a table of contents) points to a **config** and several **layers**, and the whole bundle is identified by one `sha256:...` **digest**.

![OCI image structure](/blog/oci-signing/oci-image-en.svg)

The important property: an image is **content-addressed**. Its identity is not a tag (a name like `:v1` that can be re-pointed at any time) but the **digest itself**. Change a single bit in a layer and the digest changes completely. So "same digest" means "exactly the same content".

## So what is "signing"

Now we can clear up the misconception: **signing an image does not change the image file.** The image in the diagram above is untouched after signing.

Instead, cosign creates a **separate object that vouches for that image's digest** and uploads it next to the image in the registry.

![A signed image](/blog/oci-signing/oci-image-signed-en.svg)

Here is how it works:

1. What gets signed is the image's **digest** (not a moving tag).
2. A small JSON ("payload") is built that carries that digest.
3. That payload is **signed with a private key**.
4. The payload + the signature + (depending on the mode) the signer's certificate are bundled and stored as a **separate artifact** next to the original image (a `sha256-<digest>.sig` tag, or the newer Referrers API).

The payload looks roughly like this:

```json
{
  "critical": {
    "identity": { "docker-reference": "registry/kernelcache/foo" },
    "image": { "docker-manifest-digest": "sha256:ab12ef..." },
    "type": "cosign container image signature"
  },
  "optional": null
}
```

### Why `docker-manifest-digest` is the key field

The most important field in this payload is `docker-manifest-digest`. It records **which image this signature vouches for**, by that image's digest.

When verifying, cosign **compares** the digest of "the image I am about to use" with this value in the payload. They must match exactly for cosign to accept "this signature belongs to this image". Because of that:

- **No swapping**: if someone replaces the image with a different one, its digest differs, so the old signature no longer matches.
- **No signature transplant**: take image A's signature and staple it onto image B, and B's digest won't match the payload's digest, so it fails.

In other words, the signature is bound not to a name but to the **content (digest)** - that is the fundamental reason this approach is safe.

## Kernel caches are nothing special

All of the above is standard cosign/OCI signing. So a kernel cache image's signature verifies with the plain `cosign` CLI too, and works on any OCI registry. Kernel caches are just the motivation for why this matters; the mechanism is identical to any container image.

## You choose the trust model

"Is the signature valid" is the same in every approach. What differs is **why you trust the signer**. A cluster picks its trust model with a single config switch (`mode`).

| Model | Basis of trust |
|---|---|
| **cert** | A CA you run (e.g. cert-manager) + a SAN identity. Offline / air-gap friendly. |
| **keyless** | A Sigstore identity (OIDC) + a [transparency log (Rekor)](https://docs.sigstore.dev/logging/overview/). No long-lived key. |
| **kyverno** | Delegate to a cluster admission policy and just pin the digest. |
| **disabled** | No verification (but the digest is still resolved and pinned). |

Each model - how it works and a hands-on PoC - gets its own deep dive.

- **[cert mode - self-managed PKI](/blog/oci-signing-cert-mode)** - X.509 CA chain + SAN identity with cert-manager.
- **keyless mode - Sigstore** *(coming soon)* - Fulcio short-lived certs + OIDC identity + Rekor.
- **kyverno mode - delegated admission** *(coming soon)* - a ClusterPolicy verifies and you just pin the digest.

## Try it yourself: environment setup

> This series is a write-up of what I dug into **while implementing kernel cache signing/verification in KServe**. So the PoC environment is not hand-rolled - it uses **KServe's own dev scripts**, because they match the real working setup and stand up kind + a local registry in one go.

Here is the setup every deep dive shares. First clone KServe and bring up the cluster/registry.

```bash
git clone https://github.com/kserve/kserve.git
cd kserve

# kind cluster + local registry (localhost:5001)
./hack/setup/dev/manage.kind-with-registry.sh

# working namespace
kubectl create ns kserve
```

Install cosign and openssl separately (Fedora shown here). Pin cosign to the version our code pins (v3.0.6).

```bash
sudo dnf install -y openssl jq
curl -sSfLo cosign https://github.com/sigstore/cosign/releases/download/v3.0.6/cosign-linux-amd64
sudo install -m 0755 cosign /usr/local/bin/cosign && rm cosign
```

That is the common setup. Per-mode extras (like cert-manager for cert mode) are covered in each deep dive.
