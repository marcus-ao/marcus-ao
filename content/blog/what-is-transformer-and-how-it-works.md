---
title: "What is Transformer and How it Works?"
date: "2024-12-07"
description: "这篇博客对深度学习中的Transformer架构及其工作原理进行了详细介绍。"
tags: ["Transformer", "Deep Learning", "NLP"]
image: "/pics/bedroom.webp"
locale: "zh-CN"
---

> [!NOTE]
>
> 在深度学习爆火的这几年，相信大家都一定对Transformer这个词不陌生，可以说正是由于Transformer模型的出现和不断改进，使得以自然语言处理为代表的深度学习领域发生了天翻地覆的改变，任何一个从事相关领域的人都有必要了解一下Transformer这个架构的底层原理以及它为什么能够为深度学习带来里程碑式的发展。我相信很多人和我一样，初学时看到 Attention is All You Need这篇论文时整个人都感觉头大，但这并不能成为阻碍我们学习的借口，为了驱动自己“啃下”这块硬骨头，便有了写这篇blog的念头和动力，希望它在作为自己消化理解Transformer架构的同时也能稍许帮助到其他和我一样wanna figure it out的人吧！

## 1.What is Transformer

Transformer架构在2017年由Google相关成员发布的一篇名为“[<strong>Attention is All You Need</strong>](<https://arxiv.org/abs/1706.03762>)”的论文中首次出现，其凭借独特的自注意力机制和优秀的表现能力迅速成为许多大语言模型的核心部分，例如我们最常用的ChatGPT系列模型。

![Transformer 编码器与解码器的整体架构](what-is-transformer-and-how-it-works/image-01.webp)

Transformer最初是为了解决<strong><em>序列传导</em></strong><strong>$^{1}$</strong>问题而开发的一种通过顺序数据分析来学习和理解上下文的神经网络架构，这意味着它<strong><ins>旨在解决将输入序列</ins></strong><strong><ins>转换为</ins></strong><strong><ins>输出序列的相关任务</ins></strong>，这也就是为什么它叫做“Transformer”的原因（类似于一个黑盒转换器）。

简单来说，我们可以将Transformer定义为“<strong><em>A transformer is a type of artificial intelligence model that learns to understand and generate human-like text by analyzing patterns in large amounts of text data</em></strong><strong>$^{2}$</strong>”。

![Transformer 将 How are you? 翻译为 Cómo estás?](what-is-transformer-and-how-it-works/image-02.webp)

我们知道，在传统的Encoder-Decoder架构中，RNN常被用来处理输入序列（Encoder部分）并生成输出序列（Decoder部分），其<strong><em>循环性</em></strong><strong><em>$^{3}$</em></strong>体现在序列中的每个元素在不同的时间步被逐个输入到网络中，在每个时间步中当前的输入都会与先前的状态进行结合，然后生成当前的输出和更新状态。RNN的递归结构使得信息可以从一个时间步传递到下一个时间步，这意味着当前时刻的<strong><em>隐藏状态</em></strong><strong><em>$^{4}$</em></strong>不仅仅依赖于当前的输入，还依赖于前一时刻的隐藏状态，但是当输入序列超出一定长度时RNN会面临梯度消失或者梯度爆炸的问题，这使得它将难以学习长期依赖信息。<br>

作为当前最先进的NLP模型，Transformer被认为是对传统Encoder-Decoder架构的改进，但不同的是，Transformer并不像RNN的循环性那样逐步处理输入序列，而是通过自注意力机制在同一个时间步中处理整个序列，这使得模型能够在处理输入时同时关注到序列中的所有位置。在Transformer中，每一层的输出直接依赖于整个输入序列而不依赖于先前的隐藏状态，因此信息的传递不再是线性的而是全局性的，这允许模型在处理序列时优于RNN在捕捉长范围信息依赖上的局限性。

介绍到这里，我们不难发现RNN存在如下两个主要问题，而Transformer架构正是对这两个问题进行了改良：

1. RNN按照顺序one by one地处理输入数据，这种线性循环过程无法利用专门为并行计算而设计的GPU资源，因此使得此类模型的训练速度相当缓慢；

2. 当输入序列较长数据元素之间彼此远离时，信息沿着处理链丢失的可能性就进一步加大，这使得模型无法正确获取到完整的可用信息来进行输出处理。

> 1：sequence transduction，核心任务为在输入序列与输出序列之间建立映射关系，通过捕捉输入序列中的信息来调用算法生成相应的输出序列。例如在常见的翻译任务中，输入序列可以是一段英文文本，而希望的输出序列是翻译后的中文段落；除此之外，生活中常见的语音文字识别、文本和字幕生成等应用都属于序列传导。为了实现与序列传导相关的任务，人们研发了包括Transformer在内的多种模型架构，常见的还有循环神经网络(RNN)、长短期记忆网络(LSTM)等。
>
> 2：[How Transformers Work: A Detailed Exploration of Transformer Architecture](<https://www.datacamp.com/tutorial/how-transformers-work>)
>
> 3：此处的循环性指的是模型处理序列数据时的结构特性。
>
> 4：hidden state，是指RNN在每个时间步计算得到的内部表示状态，它用于保存模型在序列处理过程中的信息。具体来说隐藏状态是一个向量，它能够捕捉到当前时刻及先前时刻的信息，使得网络可以跟踪输入序列的上下文信息。

---

## 2.How it Works

从官方论文提供的Transformer架构图中可以看出，Transformer主要由Encoder、Decoder两部分组成，其中Encoder接收初始输入序列并经过一系列处理后输出相应的矩阵表示，Decoder通过接收Encoder的矩阵输出以及自身输入迭代处理后生成最终输出。

![翻译任务中的编码器和解码器](what-is-transformer-and-how-it-works/image-03.webp)

实际上，Encoder和Decoder都是由多层组合起来的<strong><em>堆叠</em></strong><strong><em>$^{5}$</em></strong>（Encoder和Decoder的层数量保持相同），<ins>所有的Encoder都具有相同的结构，初始输入从进入到第一个Encoder后依次处理并传递至下一个Encoder，直到最后一个Encoder输出；所有的Decoder也都具有相同的结构，每个Decoder都从最后一个Encoder和自己位置的前一个Decoder获取输入</ins>。论文中的Transformer架构是由6个Encoder和6个Decoder组成，但理论上我们可以设计成任意数量层。

![由多层编码器和解码器组成的 Transformer](what-is-transformer-and-how-it-works/image-04.webp)

现在我们对Transformer的整体架构已经有了一个宽泛的理解，接下来我们将对其中的处理细节进行深入研究。

> 5：原论文中使用的是stack这个词，与数据结构中的栈有所不同的是，这里是指通过将多个相同结构的层垂直排列创建一个深度模型，使得每一层都能在处理输入时逐层传递信息，从而提高模型的学习能力与表现。

### 2.1 Encoder

从Encoder的结构中我们不难看出，输入序列先经过嵌入处理后对其进行位置编码，然后交由多头注意力模块处理，接着进行标准化后传递至前馈神经网络层中处理，最后再进行标准化后将结果输出至下一层Encoder作为输入。

![编码器内的多头注意力、前馈层与残差连接](what-is-transformer-and-how-it-works/image-05.webp)

#### 2.1.1 Input Embedding

在介绍对输入序列进行嵌入处理的工作原理之前，我们先来了解一下NLP中的嵌入概念是什么。

我们知道，计算机只能借助于数字处理来完成人类赋予它的各项任务，但在NLP中，如果我们直接将人类的自然语言文字输入给计算机，它无法独立理解这些文字的意思，这时候我们就会想办法将文字转换为计算机能够理解的形式，而文本嵌入（Text Embedding or Word Embedding）就是实现这种效果的一种方式。

文本嵌入是一种<ins>将文本中的单词或短语转换为机器可以理解的数字数据</ins>的方法，通常，生成文本嵌入的过程涉及到神经网络，神经网络学习将单词的语义编码为实数的数值向量，向量中的每个数字便代表捕捉到的文本含义的一部分，这种手段可以帮助计算机掌握单词之间的上下文和关系，常见的文本嵌入方法有Word2Vec、GloVe等。

![文本经过嵌入模型后得到向量](what-is-transformer-and-how-it-works/image-06.webp)

了解完什么是嵌入后，我们现在就能明白输入序列中的每个单词经过嵌入算法处理后会被转换为向量，这里需要注意的是嵌入操作只发生在最底部的Encoder中，上层的Encoder通过接收下层Encoder的向量输出作为输入，向量的维度大小设置为512（当然这是一个超参数，设置成512是因为基本上这是训练集中最长句子的长度）。

![How、are、you 三个词的输入嵌入](what-is-transformer-and-how-it-works/image-07.webp)

#### 2.1.2 Positional Encoding

前面我们提到过，Transformer与RNN的一个不同之处就是没有循环性，但是它却能做到考虑全局序列信息，其中原因之一就是因为使用了位置编码这一方法，通过位置编码，经过嵌入处理后的输入序列拥有了每个单词或<strong><em>token</em></strong><strong>$^{6}$</strong>的位置信息，这使得Transformer能够理解句子中每个单词的位置。

为此，人们采用各种正、余弦函数的组合来创建位置向量从而使该位置编码器能够用于任何长度的句子，在论文提供的方法中，位置向量的每个维度都由正、余弦波的唯一频率和偏移量表示，取值范围为-1到1（详情请见相关论文）。

![用正弦与余弦计算位置编码的公式](what-is-transformer-and-how-it-works/image-08.webp)

![词嵌入加上位置编码](what-is-transformer-and-how-it-works/image-09.webp)

#### 2.1.3 Multi-Head Attention

在Encoder中，多头注意力使用一种称为自注意力（self-attention）的方法使模型能够将输入序列中的每个token与其它token相关联，如在我们举的“How are you?”的例子中模型就可能会学习将单词“are”与“you”联系起来。这种机制使得Encoder在处理每个token时专注于输入序列的不同部分，我们使用注意力分数（attention score）来衡量模型对输入序列中其它部分的关注程度。

要计算注意力分数，我们首先需要得到每个token的下列三个向量：

1. Query：注意力机制中输入序列的特定token的向量，表示当前token需要从其它token中寻找什么样的信息；

2. Key：该向量是与输入序列中的特定token相关联的标识符，表示该token能够提供什么信息；

3. Value：用于保存实际信息的向量，表示该token的内容。

其中每一个Key向量都与一个Value向量相关联并用于构造注意力层的输出，当Query向量与Key向量匹配良好时，这意味着它们具有较高的注意力分数，相应的Value会在输出中得到强调。

得到了每个token的三个向量后，我们按照如下图进行运算处理。其中应注意的是，通常的注意力机制只执行一次计算将Query、Key和Value组合在一起，但<ins>在多头注意力机制中，这三个向量会被并行线性地投影（即通过一个线性变换）h次</ins>，这里的“h”指的是注意力的“头”数，意味着每个注意力头都会产生自己的输出，最终产生h维的输出值。这种增强方式能够使得模型从不同的角度关注输入信息。

![编码器各层的跳跃连接与层归一化](what-is-transformer-and-how-it-works/image-10.webp)

![多头注意力通过拼接与线性投影合并输出](what-is-transformer-and-how-it-works/image-11.webp)

首先Query、Key和Value三个向量分别通过线性层，然后Query向量与Key向量执行矩阵乘法（MatMul）来创建分数矩阵，分数矩阵用于确定每个token对其它token的重视程度，每个token都会被分配一个与其在同一时间步内的其它token相关的分数，分数越高代表二者之间“注意力越集中”（关联性越大）。

![查询矩阵与键矩阵相乘得到注意力分数](what-is-transformer-and-how-it-works/image-12.webp)

然后我们通过将得到的分数矩阵除以Key向量维数的平方根来对分数进行放缩处理，这是为了得到更为稳定的梯度值，防止后续的矩阵乘法操作出现异常。

![用维度平方根缩放注意力分数](what-is-transformer-and-how-it-works/image-13.webp)

接着我们对经过放缩处理后的分数矩阵应用Softmax函数来获得注意力权重，这将所有分数值变为0到1之间的数，突出较高的注意力分数并降低较小的注意力分数，从而增强模型有效确定哪些token应该受到更多关注的能力。

![对缩放后的分数应用 Softmax](what-is-transformer-and-how-it-works/image-14.webp)

最后我们将经过Softmax函数处理的注意力权重矩阵与Value向量进行矩阵乘法得到输出向量，在这个过程中仅保留具有较高值的token，然后将该输出向量输入至线性层以进行进一步的处理$^{7}$。

![注意力权重和值矩阵相乘](what-is-transformer-and-how-it-works/image-15.webp)

#### 2.1.4 Residual Connection and Normalization

在经过多头注意力机制处理后的输出会先与处理之前的输入相加（我们把这个操作称之为残差连接），然后再进行标准化处理。残差连接使得输入在经过多头注意力层仍然保留下来，这可以帮助模型在深层网络的情况下缓解梯度消失问题；标准化处理可以提升训练的稳定性和模型的表现能力。

![自注意力输出的残差连接与层归一化](what-is-transformer-and-how-it-works/image-16.webp)

#### 2.1.5 Feed Forward Neural Network

经过标准化操作的输出将进入前馈神经网络中进行进一步的操作，我们可以将该网络看成两个线性层之间有一个非线性激活函数（如ReLU函数），经过FFNN处理后的输出继续进行下一步的残差连接和正规化处理，最后我们便得到了整个Encoder的最终输出。

![逐位置前馈网络的线性层与 ReLU](what-is-transformer-and-how-it-works/image-17.webp)

> 6：在文本处理中，token是指构成文本的基本单元，这可以是单词、字符或者子词，我们一般将token化的文本映射到嵌入向量中来表示其在高维空间中的特征。
>
> 7：实际上由于多头的存在，我们知道在最后与Value向量进行矩阵乘法后是会得到h个输出向量的，这时我们需要将这h个矩阵拼接起来并与另外一个权重矩阵W$^{o}$进行相乘，然后再将结果输入至最后一层线性层中处理（下图以8个输出向量为例）。
>
> ![拼接多个注意力头并进行投影](what-is-transformer-and-how-it-works/image-18.webp)

---

### 2.2 Decoder

在Transformer架构中，Decoder的作用主要是负责将Encoder提取的特征向量转换为输出序列，与Encoder的结构类似，Decoder拥有两个多头注意力层、一个前馈网络层以及层与层之间的残差连接与正规化处理。

在Transformer模型中，Decoder的工作过程是自回归（指在生成序列时依赖于先前已经生成的输出）的，它以一个特殊的起始token（通常称为“&lt;START&gt;”或“&lt;BOS&gt;”）作为触发条件开始生成输出序列；同时Decoder还结合了Encoder的包含丰富的注意力信息的输出，这将帮助Decoder在生成新的token时参考源序列的上下文信息，这个解码过程会一直持续进行直到生成一个特定的token触发停止条件。

![解码器的内部结构](what-is-transformer-and-how-it-works/image-19.webp)

#### 2.2.1 Output Embedding

与Encoder中的嵌入操作类似，这里需要注意的是输入的“Outputs(shifted right)”实际上是指目标序列，即在训练过程中Decoder需要生成的真实输出（如翻译任务中的目标句子），在被输入到Decoder之前，这个目标序列会经过一个右移操作，目的是为了Decoder生成下一步预测值时提供已生成的上下文信息。当然如果是在预测过程中，此时我们输入的数据中没有目标序列，便使用Decoder先前训练产生的输出作为Outputs输入。

#### 2.2.2 Positional Encoding

与Encoder中的位置编码操作类似，Decoder将输入序列进行位置编码以产生位置向量，然后将位置向量与输入向量连接并进一步输入至第一个多头注意力层（即Masked Multi-Head Attention）。

#### 2.2.3 Masked Multi-Head Attention

掩码多头注意力层的工作机制类似于Encoder中的多头注意力工作机制，但二者之间有一个比较大的区别：它防止关注当前位置token的后续token序列信息，这意味着当前时间步及之前时间步的token不会受到未来时间步将要处理token的影响。

例如当计算“How are you?”这个序列中“are”的注意力分数时，此时模型在处理时会将“How”和“are”两个token考虑进去，但是不会考虑原序列中的“you”和“?”这两个token（具体实现手段是将这两个token的注意力分数赋无穷小或负无穷）。这种掩码手段确保了模型在特定位置预测时只依赖于当前及先前位置的信息进行输出。

![前瞻掩码在注意力分数上屏蔽后续位置](what-is-transformer-and-how-it-works/image-20.webp)

#### 2.2.4 Encoder-Decoder Multi-Head Attention

在Decoder的第二个多头注意力层中，第一个多头注意力层处理过后的输出作为Query向量，而Encoder层的输出则充当Key和Value向量，这使得当前Decoder的查询能够得到Encoder有效的上下文信息，从而生成更准确和相关的翻译或者文本输出。

我们可以简单理解为模型将处理“Query”与“Key”的相似性，以确定哪些“Value”应该被拾取从而帮助生成下一个单词。其中的经过线性层、矩阵乘法、连接等操作都与Encoder中的多头注意力层类似。

![解码器中两处注意力子层的数据流](what-is-transformer-and-how-it-works/image-21.webp)

---

### 2.3 Linear Classifier and Softmax Function

通过Decoder后的数据最后会来到最终的线性层与SoftMax激活函数中进行处理，其中线性层是一个简单的全连接神经网络，充当分类器的作用，它将Decoder输出的向量投影至一个更大的向量，我们称之为logits向量，向量的大小对应于涉及的类别总数（即词汇表中包含的非重复token总数）。例如假设模型从训练数据集中学习了1000个token（不包括重复出现的token），这就将令logits向量的维度变为1000（我们可以看做是一个数组），每个维度对应着一个token的分数。接着将logits向量输入至SoftMax层，向量中的分数便会进一步被转换成概率（概率之和为1），概率中最大者的索引便会被指向模型预测下一个token的位置并输出对应的token。

![解码器末端的线性层与 Softmax](what-is-transformer-and-how-it-works/image-22.webp)

![由解码器输出到词汇预测的过程](what-is-transformer-and-how-it-works/image-23.webp)

---

## 3. Building a Trasnformer with PyTorch

```python
# 安装所需环境和依赖并导入相关库
!pip3 install torch torchvision torchaudio
import torch
import torch.nn as nn
import torch.optim as optim
import torch.utils.data as data
import math
import copy

# 对多头注意力层进行定义
class MultiHeadAttention(nn.Module):
    def __init__(self, d_model, num_heads):
        super(MultiHeadAttention, self).__init__()
        # Ensure that the model dimension (d_model) is divisible by the number of heads
        assert d_model % num_heads == 0, "d_model must be divisible by num_heads"

        # Initialize dimensions
        self.d_model = d_model # Model's dimension
        self.num_heads = num_heads # Number of attention heads
        self.d_k = d_model // num_heads # Dimension of each head's key, query, and value

        # Linear layers for transforming inputs
        self.W_q = nn.Linear(d_model, d_model) # Query transformation
        self.W_k = nn.Linear(d_model, d_model) # Key transformation
        self.W_v = nn.Linear(d_model, d_model) # Value transformation
        self.W_o = nn.Linear(d_model, d_model) # Output transformation

    def scaled_dot_product_attention(self, Q, K, V, mask=None):
        # Calculate attention scores
        attn_scores = torch.matmul(Q, K.transpose(-2, -1)) / math.sqrt(self.d_k)

        # Apply mask if provided (useful for preventing attention to certain parts like padding)
        if mask is not None:
            attn_scores = attn_scores.masked_fill(mask == 0, -1e9)

        # Softmax is applied to obtain attention probabilities
        attn_probs = torch.softmax(attn_scores, dim=-1)

        # Multiply by values to obtain the final output
        output = torch.matmul(attn_probs, V)
        return output

    def split_heads(self, x):
        # Reshape the input to have num_heads for multi-head attention
        batch_size, seq_length, d_model = x.size()
        return x.view(batch_size, seq_length, self.num_heads, self.d_k).transpose(1, 2)

    def combine_heads(self, x):
        # Combine the multiple heads back to original shape
        batch_size, _, seq_length, d_k = x.size()
        return x.transpose(1, 2).contiguous().view(batch_size, seq_length, self.d_model)

    def forward(self, Q, K, V, mask=None):
        # Apply linear transformations and split heads
        Q = self.split_heads(self.W_q(Q))
        K = self.split_heads(self.W_k(K))
        V = self.split_heads(self.W_v(V))

        # Perform scaled dot-product attention
        attn_output = self.scaled_dot_product_attention(Q, K, V, mask)

        # Combine heads and apply output transformation
        output = self.W_o(self.combine_heads(attn_output))
        return output

# 对位置前馈网络进行定义
class PositionWiseFeedForward(nn.Module):
    def __init__(self, d_model, d_ff):
        super(PositionWiseFeedForward, self).__init__()
        self.fc1 = nn.Linear(d_model, d_ff)
        self.fc2 = nn.Linear(d_ff, d_model)
        self.relu = nn.ReLU()

    def forward(self, x):
        return self.fc2(self.relu(self.fc1(x)))

# 对位置编码层进行定义
class PositionalEncoding(nn.Module):
    def __init__(self, d_model, max_seq_length):
        super(PositionalEncoding, self).__init__()

        pe = torch.zeros(max_seq_length, d_model)
        position = torch.arange(0, max_seq_length, dtype=torch.float).unsqueeze(1)
        div_term = torch.exp(torch.arange(0, d_model, 2).float() * -(math.log(10000.0) / d_model))

        pe[:, 0::2] = torch.sin(position * div_term)
        pe[:, 1::2] = torch.cos(position * div_term)

        self.register_buffer('pe', pe.unsqueeze(0))

    def forward(self, x):
        return x + self.pe[:, :x.size(1)]

# 构建Encoder层
class EncoderLayer(nn.Module):
    def __init__(self, d_model, num_heads, d_ff, dropout):
        super(EncoderLayer, self).__init__()
        self.self_attn = MultiHeadAttention(d_model, num_heads)
        self.feed_forward = PositionWiseFeedForward(d_model, d_ff)
        self.norm1 = nn.LayerNorm(d_model)
        self.norm2 = nn.LayerNorm(d_model)
        self.dropout = nn.Dropout(dropout)

    def forward(self, x, mask):
        attn_output = self.self_attn(x, x, x, mask)
        x = self.norm1(x + self.dropout(attn_output))
        ff_output = self.feed_forward(x)
        x = self.norm2(x + self.dropout(ff_output))
        return x

# 构建Decoder层
class DecoderLayer(nn.Module):
    def __init__(self, d_model, num_heads, d_ff, dropout):
        super(DecoderLayer, self).__init__()
        self.self_attn = MultiHeadAttention(d_model, num_heads)
        self.cross_attn = MultiHeadAttention(d_model, num_heads)
        self.feed_forward = PositionWiseFeedForward(d_model, d_ff)
        self.norm1 = nn.LayerNorm(d_model)
        self.norm2 = nn.LayerNorm(d_model)
        self.norm3 = nn.LayerNorm(d_model)
        self.dropout = nn.Dropout(dropout)

    def forward(self, x, enc_output, src_mask, tgt_mask):
        attn_output = self.self_attn(x, x, x, tgt_mask)
        x = self.norm1(x + self.dropout(attn_output))
        attn_output = self.cross_attn(x, enc_output, enc_output, src_mask)
        x = self.norm2(x + self.dropout(attn_output))
        ff_output = self.feed_forward(x)
        x = self.norm3(x + self.dropout(ff_output))
        return x

# 构建完整的Transformer模型
class Transformer(nn.Module):
    def __init__(self, src_vocab_size, tgt_vocab_size, d_model, num_heads, num_layers, d_ff, max_seq_length, dropout):
        super(Transformer, self).__init__()
        self.encoder_embedding = nn.Embedding(src_vocab_size, d_model)
        self.decoder_embedding = nn.Embedding(tgt_vocab_size, d_model)
        self.positional_encoding = PositionalEncoding(d_model, max_seq_length)

        self.encoder_layers = nn.ModuleList([EncoderLayer(d_model, num_heads, d_ff, dropout) for _ in range(num_layers)])
        self.decoder_layers = nn.ModuleList([DecoderLayer(d_model, num_heads, d_ff, dropout) for _ in range(num_layers)])

        self.fc = nn.Linear(d_model, tgt_vocab_size)
        self.dropout = nn.Dropout(dropout)

    def generate_mask(self, src, tgt):
        src_mask = (src != 0).unsqueeze(1).unsqueeze(2)
        tgt_mask = (tgt != 0).unsqueeze(1).unsqueeze(3)
        seq_length = tgt.size(1)
        nopeak_mask = (1 - torch.triu(torch.ones(1, seq_length, seq_length), diagonal=1)).bool()
        tgt_mask = tgt_mask & nopeak_mask
        return src_mask, tgt_mask

    def forward(self, src, tgt):
        src_mask, tgt_mask = self.generate_mask(src, tgt)
        src_embedded = self.dropout(self.positional_encoding(self.encoder_embedding(src)))
        tgt_embedded = self.dropout(self.positional_encoding(self.decoder_embedding(tgt)))

        enc_output = src_embedded
        for enc_layer in self.encoder_layers:
            enc_output = enc_layer(enc_output, src_mask)

        dec_output = tgt_embedded
        for dec_layer in self.decoder_layers:
            dec_output = dec_layer(dec_output, enc_output, src_mask, tgt_mask)

        output = self.fc(dec_output)
        return output

# 准备样本训练数据
src_vocab_size = 5000
tgt_vocab_size = 5000
d_model = 512
num_heads = 8
num_layers = 6
d_ff = 2048
max_seq_length = 100
dropout = 0.1

transformer = Transformer(src_vocab_size, tgt_vocab_size, d_model, num_heads, num_layers, d_ff, max_seq_length, dropout)

# 生成随机的训练集数据
src_data = torch.randint(1, src_vocab_size, (64, max_seq_length))  # (batch_size, seq_length)
tgt_data = torch.randint(1, tgt_vocab_size, (64, max_seq_length))  # (batch_size, seq_length)

# 训练模型
criterion = nn.CrossEntropyLoss(ignore_index=0)
optimizer = optim.Adam(transformer.parameters(), lr=0.0001, betas=(0.9, 0.98), eps=1e-9)

transformer.train()

for epoch in range(100):
    optimizer.zero_grad()
    output = transformer(src_data, tgt_data[:, :-1])
    loss = criterion(output.contiguous().view(-1, tgt_vocab_size), tgt_data[:, 1:].contiguous().view(-1))
    loss.backward()
    optimizer.step()
    print(f"Epoch: {epoch+1}, Loss: {loss.item()}")

# 对模型性能进行评估
transformer.eval()

# 生成随机的验证集数据
val_src_data = torch.randint(1, src_vocab_size, (64, max_seq_length))  # (batch_size, seq_length)
val_tgt_data = torch.randint(1, tgt_vocab_size, (64, max_seq_length))  # (batch_size, seq_length)

with torch.no_grad():

    val_output = transformer(val_src_data, val_tgt_data[:, :-1])
    val_loss = criterion(val_output.contiguous().view(-1, tgt_vocab_size), val_tgt_data[:, 1:].contiguous().view(-1))
    print(f"Validation Loss: {val_loss.item()}")
```

具体的运行结果可以参见如下PDF文件（基于Google Colab云环境）

[transformer.ipynb - Colab.pdf](/content/blog/what-is-transformer-and-how-it-works/transformer-colab.pdf)

---

## 4. Reference

[https://arxiv.org/pdf/1706.03762](<https://arxiv.org/pdf/1706.03762>)

[https://www.datacamp.com/tutorial/how-transformers-work](<https://www.datacamp.com/tutorial/how-transformers-work>)

[https://jalammar.github.io/illustrated-transformer/](<https://jalammar.github.io/illustrated-transformer/>)

[https://www.datacamp.com/tutorial/building-a-transformer-with-py-torch](<https://www.datacamp.com/tutorial/building-a-transformer-with-py-torch>)

[https://openai.com/index/introducing-text-and-code-embeddings](<https://openai.com/index/introducing-text-and-code-embeddings>)
