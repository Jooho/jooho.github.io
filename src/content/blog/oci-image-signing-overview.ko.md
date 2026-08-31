---
title: "OCI 이미지 서명과 검증, 커널 캐시로 시작하기"
description: "왜 이미지 서명이 필요한지, cosign이 무엇이고 서명이 실제로 어떻게 이뤄지는지, 그리고 신뢰 모델은 어떻게 고르는지 - 커널 캐시 이미지를 예로 든 개요."
pubDate: 2026-08-30
tags: ["oci-signing", "cosign", "security"]
series: "OCI Image Signing"
seriesOrder: 0
lang: ko
translationKey: oci-image-signing
---

컨테이너 이미지는 노드로 당겨져 **실행**됩니다. 그 이미지가 중간에 변조되거나 다른 것으로 바꿔치기될 수 있다면, 그건 클러스터에서 정체불명의 코드가 도는 것과 같습니다. 그래서 노드가 이미지를 믿고 쓰기 전에 "이게 진짜이고, 만든 뒤로 안 바뀌었나"를 확인할 수 있어야 합니다.

이 글은 이미지를 **만들 때 서명(sign)** 하고, **쓰기 전에 검증(verify)** 하는 이야기입니다. 큰 그림은 이렇습니다.

![서명과 검증의 큰 그림](/blog/oci-signing/overview.svg)

예시는 커널 캐시 이미지 - 미리 컴파일된 GPU 커널을 담아 서빙 파드에 마운트되는 이미지 - 를 쓰지만, **커널 캐시도 결국 평범한 OCI 이미지**입니다. 그래서 여기서 다루는 서명/검증은 어떤 컨테이너 이미지에나 똑같이 적용됩니다.

## 왜 서명/검증이 필요한가

커널 캐시 이미지는 GPU에서 실행됩니다. 즉 이미지가 변조되면 노드에서 임의 코드가 돌 수 있습니다. 게다가 이 이미지는 클러스터 안에서 만들어져 여러 노드가 나눠 쓰기 때문에, 어떤 노드가 그걸 믿고 쓰기 전에 진위 확인이 꼭 필요합니다.

정리하면 두 지점이 생깁니다.

- **서명**: 이미지를 만든 직후, 신뢰할 수 있는 주체가 "이건 내가 만든 것"이라고 암호학적으로 도장을 찍는다.
- **검증**: 노드가 이미지를 소비(마운트/추출)하기 직전에 그 도장을 확인하고, 통과하면 digest로 고정(pin)해서 쓴다.

## 그럼 이걸 직접 다 만들어야 할까 - cosign

서명과 검증을 직접 구현하려면 payload 포맷을 정하고, 키로 서명하고, 그 결과를 레지스트리 어딘가에 저장하고, 검증 쪽에서 다시 그걸 찾아 맞춰보고... 할 일이 꽤 많습니다. 다행히 **이걸 위해 이미 만들어진 프로젝트**가 있습니다. 바로 **cosign**입니다.

**cosign**은 [Sigstore](https://www.sigstore.dev/) 프로젝트의 서명 도구(CLI + Go SDK)로, 오늘날 컨테이너 이미지 서명의 사실상 표준입니다. 핵심 아이디어는 **서명을 이미지 옆, 즉 OCI 레지스트리에 함께 저장**한다는 것입니다. 별도의 서명 서버나 인프라 없이, 이미 쓰고 있는 레지스트리만 있으면 서명/검증을 CI, 컨트롤러, 노드 어디에든 붙일 수 있습니다.

그래서 우리도 바닥부터 만들지 않고 cosign을 씁니다. 그렇다면 cosign이 이미지에 "서명"한다는 게 실제로 무슨 뜻일까요? 그걸 이해하려면 먼저 OCI 이미지가 어떻게 생겼는지 봐야 합니다.

## 먼저, OCI 이미지는 어떻게 생겼나

컨테이너 이미지는 하나의 파일이 아니라, **manifest(목차)** 가 **config** 와 여러 개의 **layer** 를 가리키는 구조입니다. 그리고 이 전체 묶음은 `sha256:...` 형태의 **digest** 하나로 식별됩니다.

![OCI 이미지 구조](/blog/oci-signing/oci-image.svg)

여기서 중요한 성질: 이미지는 **내용 주소화(content-addressed)** 되어 있습니다. 즉 이미지의 정체성은 태그(`:v1` 같은, 언제든 다른 것을 가리키게 바뀔 수 있는 이름)가 아니라 **digest 그 자체**입니다. layer의 한 비트만 바뀌어도 digest가 통째로 바뀝니다. 그래서 "digest가 같다"는 건 "내용이 완전히 동일하다"는 뜻입니다.

## 그래서 "서명"이란 무엇인가

이제 오해를 풀 수 있습니다. **이미지에 서명한다고 이미지 파일을 바꾸는 게 아닙니다.** 위 그림의 이미지는 서명 후에도 그대로입니다.

cosign은 대신 그 이미지의 **digest를 보증하는 별도의 객체**를 만들어 레지스트리에 함께 올립니다.

![서명된 이미지](/blog/oci-signing/oci-image-signed.svg)

동작은 이렇습니다.

1. 서명 대상은 이미지의 **digest** 입니다 (움직이는 태그가 아니라).
2. 그 digest가 담긴 작은 JSON("payload")을 만듭니다.
3. 이 payload를 **개인키로 서명**합니다.
4. payload + 서명값 + (모드에 따라) 서명자 인증서를 묶어, 원본 이미지 옆에 **별도 아티팩트**로 저장합니다 (`sha256-<digest>.sig` 태그 또는 최신 방식인 Referrers API).

payload는 대략 이렇게 생겼습니다.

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

### `docker-manifest-digest` 가 핵심인 이유

이 payload에서 가장 중요한 필드가 `docker-manifest-digest` 입니다. 이건 **"이 서명이 어떤 이미지를 보증하는가"** 를 그 이미지의 digest로 박아둔 값입니다.

검증할 때 cosign은 "지금 내가 쓰려는 이미지의 digest"와 payload에 적힌 이 값을 **대조**합니다. 둘이 정확히 같아야만 "이 서명은 바로 이 이미지의 것"이라고 인정합니다. 덕분에:

- **바꿔치기 방지**: 누가 이미지를 다른 것으로 갈아끼우면 digest가 달라지므로, 예전 서명은 더 이상 맞지 않습니다.
- **서명 이식(transplant) 방지**: A 이미지의 서명을 떼어 B 이미지에 붙여도, B의 digest와 payload의 digest가 어긋나 통과하지 못합니다.

즉 서명이 이름이 아니라 **내용(digest)에 단단히 묶여** 있는 것 - 이게 이 방식이 안전한 근본 이유입니다.

## 커널 캐시라고 특별하지 않다

여기까지가 전부 표준 cosign/OCI 서명입니다. 그래서 커널 캐시 이미지의 서명도 `cosign` CLI로 그대로 검증되고, OCI 레지스트리라면 어디서든 동작합니다. 커널 캐시는 "왜 이게 중요한가"를 보여주는 동기일 뿐, 메커니즘 자체는 일반 컨테이너 이미지와 똑같습니다.

## 신뢰 모델은 고를 수 있다

"서명이 유효한가"까지는 어느 방식이나 같습니다. 갈리는 건 **"그 서명자를 왜 믿느냐"** 입니다. 클러스터는 설정 한 줄(mode)로 자기 신뢰 모델을 고릅니다.

| 모델 | 신뢰 근거 |
|---|---|
| **cert** | 내가 운영하는 CA(cert-manager 등) + SAN 신원. 오프라인/air-gap. |
| **keyless** | Sigstore 신원(OIDC) + [투명성 로그(Rekor)](https://docs.sigstore.dev/logging/overview/). 장기 키 없음. |
| **kyverno** | 클러스터 admission 정책에 위임하고 digest만 pin. |
| **disabled** | 검증 안 함(단, digest는 resolve해서 pin). |

각 모델의 구체적인 동작과 직접 해보는 PoC는 딥다이브에서 다룹니다.

- **[cert 모드 - 자체 PKI](/blog/oci-signing-cert-mode/ko)** - cert-manager로 X.509 CA 체인 + SAN 신원.
- **keyless 모드 - Sigstore** *(작성 예정)* - Fulcio 단명 인증서 + OIDC 신원 + Rekor.
- **kyverno 모드 - admission 위임** *(작성 예정)* - ClusterPolicy가 검증하고 digest만 pin.

## 직접 해보기: 환경 준비

> 이 시리즈는 **KServe의 kernel cache 서명/검증 기능을 구현하면서** 조사한 내용을 정리한 것입니다. 그래서 PoC 환경도 손으로 세팅하지 않고 **KServe 레포의 개발용 스크립트**를 그대로 씁니다 - 실제 작업 환경과 동일하고, kind + 로컬 registry를 한 번에 세팅해 주기 때문입니다.

각 딥다이브가 공통으로 쓰는 준비입니다. 먼저 KServe를 clone하고 클러스터/레지스트리를 올립니다.

```bash
git clone https://github.com/kserve/kserve.git
cd kserve

# kind 클러스터 + 로컬 registry (localhost:5001)
./hack/setup/dev/manage.kind-with-registry.sh

# 작업 네임스페이스
kubectl create ns kserve
```

cosign과 openssl은 별도로 설치합니다(Fedora 기준). cosign은 우리 코드가 pin한 버전(v3.0.6)에 맞춥니다.

```bash
sudo dnf install -y openssl jq
curl -sSfLo cosign https://github.com/sigstore/cosign/releases/download/v3.0.6/cosign-linux-amd64
sudo install -m 0755 cosign /usr/local/bin/cosign && rm cosign
```

여기까지가 공통 준비입니다. 모드별 추가 설치(예: cert 모드의 cert-manager)는 각 딥다이브에서 다룹니다.
