---
status: published
title: "Implementation of Three Classical Neural Network Projects Based on Keras"
date: "2024-09-30"
description: "这篇博客是基于Keras对三个经典的神经网络项目进行学习的笔记，分别为IMDB电影二分类问题、Reuters新闻主题多分类问题和Boston房价预测回归问题。"
tags: ["Deep Learning", "Keras", "Projects"]
image: "/pics/excavation.webp"
locale: "zh-CN"
---

> [!NOTE]
>
> 在这篇笔记中，我们将通过对三个经典的神经网络项目（IMDB电影评论二分类问题、Reuters新闻主题多分类问题以及Boston房价预测问题）进行实现来加深理解神经网络的工作原理，其中依赖的环境为Python下的Keras深度学习框架。

我们知道，神经网络的训练主要围绕如下四个方面：

- 输入数据和输出目标

- 网络层

- 损失函数

- 优化器

若干层连接组合在一起构成网络，输入数据经过一系列层的处理后得到预测值，然后损失函数将预测值与预期目标值进行比较得到损失值，损失值用来衡量预测值与预期目标值之间的差异程度，接着优化器使用这个损失值来更新网络的参数，通过不断重复上述过程直至得到的损失值符合我们的要求。所以我们在编程设计网络模型时也就是围绕着这四个方面进行功能实现。

![网络层、损失函数和优化器之间的关系](keras-classical-neural-network-projects/image-01.webp)

---

## 一、IMDB电影评论二分类问题

在这个问题中，我们使用的数据集为[<strong><mark>IMDB数据集</mark></strong>](<https://www.tensorflow.org/api_docs/python/tf/keras/datasets/imdb>)，它包含来自互联网电影数据库（IMDB）的50,000条严重两极分化的评论，数据集被分为用于训练的25,000条评论和用于测试的25,000条评论，其中训练集和测试集都包含50%的正面评论（Positive）与50%的负面评论（Negative）。我们的目标是根据电影评论中的文字内容将其划分为正面或者负面。

IMDB数据集内置在Keras库中，它已经经过了将电影评论（英文单词序列）转换为整数序列的预处理，其中每个整数代表字典中的某个单词（做这一步的原因是计算机处理数要比处理语言文字快捷方便得多）。我们在第一次调用它时会下载这个大约80MB的数据集。

![IMDB 词索引数据文件](keras-classical-neural-network-projects/image-02.webp)

[<strong><mark>https://storage.googleapis.com/tensorflow/tf-keras-datasets/imdb\_word\_index.json</mark></strong>](<https://storage.googleapis.com/tensorflow/tf-keras-datasets/imdb_word_index.json>)

接下来我们构建相关的神经网络来实现二分类的目标，具体的构建思路便是上文提到的四个方面。

### 1. 数据加载与处理

```python
# Import the relevant libraries (install them by yourself in advance)
import numpy as np
import matplotlib.pyplot as plt
from tensorflow import keras
from tensorflow.keras.datasets import imdb
from tensorflow.keras import layers
from tensorflow.keras import optimizers
from tensorflow.keras import losses
from tensorflow.keras import metrics
```

```python
# Data overviewing and preparing
(train_data, train_labels), (test_data, test_labels) = imdb.load_data(num_words=10000)

word_index = imdb.get_word_index()
reverse_word_index = dict(
    [(value, key) for (key, value) in word_index.items()]
)
decoded_review = " ".join(
    [reverse_word_index.get(i - 3, "?") for i in train_data[0]]
)

def vectorize_sequences(sequences, dimension=10000):
    results = np.zeros((len(sequences), dimension))
    for i, sequence in enumerate(sequences):
        for j in sequence:
            results[i, j] = 1.
    return results

x_train = vectorize_sequences(train_data)
x_test = vectorize_sequences(test_data)
y_train = np.asarray(train_labels).astype("float32")
y_test = np.asarray(test_labels).astype("float32")
```

代码中的参数num\_words=10000表示保留训练数据中前10,000个最常出现的单词，舍弃低频单词，这样得到的向量数据不至于太大，方便计算机进行运算和处理；由于将单词范围限制在了前10,000个，故单词索引不会超过9,999。

train\_data和test\_data这两个变量都是由评论组成的列表，每条评论又是单词索引组成的列表（表示一系列单词）；train\_labels和test\_labels都是由0和1组成的列表，其中0代表Negative，1代表Positive。

![IMDB 数据加载与预处理代码](keras-classical-neural-network-projects/image-03.webp)

![IMDB 数据向量化后的特征与标签](keras-classical-neural-network-projects/image-04.webp)

word\_index是一个获取原词汇表并返回单词及其对应整数索引的字典，reverse\_word\_index的作用是将字典中原来的键值对反转（原来是单词对应整数索引），将整数索引映射为单词（可以通过索引查找单词），方便下一步的decoded\_review将评论进行解码（解码过程中i减去了3，因为0、1、2索引是为“padding”（填充）、“start of sequence”（序列开始）、“unknown”（未知词）分别保留的索引）。

由于我们不能直接将整数序列直接输入进神经网络中，所以我们通过vectorize\_sequences函数将评论的整数索引序列转换为一个二进制矩阵来表示每个单词是否出现在评论中。dimension=10000代表矩阵的列数为10,000（对应保留的前10,000个单词这个数量），results\[i, j\] = 1表示在第i个评论中第j个单词出现。

x\_train，x\_test是训练集特征数据和测试集特征数据通过vectorize\_sequences函数处理后得到的二进制矩阵，y\_train，y\_test是将训练集标签和测试集标签转换为Numpy数组后的结果，其数据类型为float32是便于与TensorFlow框架兼容。

---

### 2. 模型构建与验证

现在，我们的输入数据是向量形式，而标签是两个标量（1和0），对于这种比较简单的情况，带有Relu激活函数的全连接层（Dense Layer）的简单堆叠表现得很好，所以我们计划网络的中间层使用Relu作为激活函数，最后一层使用Sigmoid函数来输出一个0-1范围之间的概率值。

![IMDB 二分类网络结构](keras-classical-neural-network-projects/image-05.webp)

接着我们需要选择恰当的损失函数和优化器，由于面对的是一个二分类问题且网络的输出值为概率，所以我们使用Binary Crossentropy（二元交叉熵）损失（二元交叉熵是一种用于二分类问题的损失函数，它用于衡量模型预测的概率分布与实际标签分布之间的差异，常在神经网络的训练过程中评估模型的性能并指导参数更新）和RMSprop优化器（Root Mean Square Propagation, 一种用于训练神经网络的自适应学习率优化算法，适合处理梯度稀疏或者非平稳目标问题）。

```python
# Building model
model = keras.Sequential([
    layers.Dense(16, activation="relu"),
    layers.Dense(16, activation="relu"),
    layers.Dense(1, activation="sigmoid")
])
model.compile(optimizer="rmsprop",
              loss="binary_crossentropy",
              metrics=["accuracy"])
```

为了在训练过程中监控模型在未知数据上的准确度，我们将原始数据留出10,000个样本作为验证集，并使用512个样本组成的批量数据（batch）将模型训练20个轮次（epoch）（即对x\_train和y\_train两个张量中的所有样本进行迭代训练20次）。

```python
# Validating model
x_val = x_train[:10000]
partial_x_train = x_train[10000:]
y_val = y_train[:10000]
partial_y_train = y_train[10000:]

history = model.fit(partial_x_train,
                    partial_y_train,
                    epochs=20,
                    batch_size=512,
                    validation_data=(x_val, y_val))
history_dict = history.history
history_dict.keys()
```

这里我们调用model.fit()方法返回了一个history对象，这个对象有一个成员history字典，其中包含了训练过程中的所有数据。

![IMDB 模型训练日志](keras-classical-neural-network-projects/image-06.webp)

我们会发现字典中包含4个字段，分别对应训练过程和验证过程中监控的指标，接下来我们使用Matplotlib库将训练和验证过程中的损失与准确度可视化。

```python
# Visualizing the training & validation loss
loss_values = history_dict['loss']
val_loss_values = history_dict['val_loss']
epochs = range(1, len(loss_values) + 1)
plt.plot(epochs, loss_values, 'bo', label="Training Loss")
plt.plot(epochs, val_loss_values, 'b', label="Validation Loss")
plt.title("Training & Validation Loss")
plt.xlabel("Epochs")
plt.ylabel("Loss")
plt.legend()
plt.show()
```

```python
# Visualizing the training & validation accuracy
acc = history_dict['accuracy']
val_acc = history_dict['val_accuracy']
plt.plot(epochs, acc, 'bo', label="Training Accuracy")
plt.plot(epochs, val_acc, 'b', label="Validation Accuracy")
plt.title("Training & Validation Accuracy")
plt.xlabel("Epochs")
plt.ylabel("Accuracy")
plt.legend()
plt.show()
```

![IMDB 训练损失与验证损失曲线](keras-classical-neural-network-projects/image-07.webp)

![IMDB 训练准确率与验证准确率曲线](keras-classical-neural-network-projects/image-08.webp)

---

### 3. 结果预测与优化

训练好网络之后，我们可以使用predict()方法来得到评论为正面的可能性大小（大于0.9或小于0.1代表模型对某些样本的结果非常确信，在0.5左右摆动代表对某些样本结果不太确定）。

```python
# Predict
model.predict(x_test)
```

![IMDB 模型的预测概率](keras-classical-neural-network-projects/image-09.webp)

通过上面的可视化图我们不难观察出网络在第5轮后出现了过拟合，这代表模型在第5轮学习后学到的表示仅针对训练数据，无法泛化至训练集以外的数据。为了解决这种情况，我们可以使用减少训练轮次的方法（当然不止这一种）来降低过拟合情况。

```python
# Retraining a model to reduce overfitting
model = keras.Sequential([
    layers.Dense(16, activation='relu'),
    layers.Dense(16, activation='relu'),
    layers.Dense(1, activation='sigmoid')
])
model.compile(optimizer='rmsprop',
              loss='binary_crossentropy',
              metrics=['accuracy'])
model.fit(x_train, y_train, epochs=6, batch_size=512) # 根据上述训练20轮次的验证集准确度来看，epochs设置为5或6或7均可，我这里设置成6
results = model.evaluate(x_test, y_test)
results
```

![重新训练 IMDB 模型后的评估结果](keras-classical-neural-network-projects/image-10.webp)

除了改变训练轮次的数量来提升网络性能，我们还可以改变网络的架构来看是否能提升模型的表现，例如增加或减少隐藏层的数量及每一层的隐藏单元、更换其它激活函数、使用其它损失函数等。

```python
# Try something different
model = keras.Sequential([
    layers.Dense(32, activation='tanh'),
    layers.Dense(16, activation='tanh'),
    layers.Dense(1, activation='sigmoid')
])
model.compile(optimizer='rmsprop',
              loss='mse',
              metrics=['accuracy'])
model.fit(x_train, y_train, epochs=20, batch_size=512)
results = model.evaluate(x_test, y_test)
results
```

![调整 IMDB 网络配置后的训练日志](keras-classical-neural-network-projects/image-11.webp)

---

## 二、Reuters新闻主题多分类问题

在这个问题中，我们使用的数据集为[<strong><mark>路透社数据集</mark></strong>](<https://www.tensorflow.org/api_docs/python/tf/keras/datasets/reuters>)，由路透社于1986年发布，它包含许多短新闻及其相对应的主题，是一个简单且广泛使用的文本分类数据集，其中包括46个不同的主题，虽然各个主题中的样本数量不一，但是训练集中的每个主题都至少含有10个样本。由于每个样本数据点只能划分为一个类别，很显然这是一个单标签、多分类（single-label, multiclass classification）的问题。

和IMDB数据集一样，reuters数据集也内置在了Keras库中，也已经经过了将单词序列转换为整数序列的预处理，所以我们对它的处理会类似于对IMDB数据集的处理。

![Reuters 词索引数据文件](keras-classical-neural-network-projects/image-12.webp)

[<strong><mark>https://storage.googleapis.com/tensorflow/tf-keras-datasets/reuters\_word\_index.json</mark></strong>](<https://storage.googleapis.com/tensorflow/tf-keras-datasets/reuters_word_index.json>)

Numpy二进制数据集文件：[<strong><mark>https://storage.googleapis.com/tensorflow/tf-keras-datasets/reuters.npz</mark></strong>](<https://storage.googleapis.com/tensorflow/tf-keras-datasets/reuters.npz>)

---

### 1. 数据加载与处理

```python
# Import the relevant libraries (install them by yourself in advance)
import numpy as np
import matplotlib.pyplot as plt
from tensorflow import keras
from tensorflow.keras.datasets import reuters
from tensorflow.keras import layers
from tensorflow.keras import optimizers
from tensorflow.keras import losses
from tensorflow.keras import metrics
```

```python
# Data overviewing and preparing
(train_data, train_labels), (test_data, test_labels) = reuters.load_data(num_words=10000)
word_index = reuters.get_word_index()
reverse_word_index = dict([(value, key) for (key, value) in word_index.items()])
decoded_newswire = " ".join([reverse_word_index.get(i - 3, "?") for i in train_data[0]])

def vectorize_sequences(sequences, dimension=10000):
    results = np.zeros((len(sequences), dimension))
    for i, sequence in enumerate(sequences):
        for j in sequence:
            results[i, j] = 1.
    return results
def to_one_hot(labels, dimension=46):
    results = np.zeros((len(labels), dimension))
    for i, label in enumerate(labels):
        results[i, label] = 1.
    return results

x_train = vectorize_sequences(train_data)
x_test = vectorize_sequences(test_data)
y_train = to_one_hot(train_labels)
y_test = to_one_hot(test_labels)
```

与IMDB数据集一样，参数num\_words=10000将数据限定为前10000个最常出现的单词，数据集中含有8982个训练样本和2246个测试样本，其中每个样本都是一个表示单词索引的整数列表，样本标签是一个0-45之间的编号，对应着主题索引编号。

![Reuters 数据预处理的运行结果](keras-classical-neural-network-projects/image-13.webp)

![Reuters 训练标签示例](keras-classical-neural-network-projects/image-14.webp)

接着我们使用了与IMDB数据集相同的处理来对数据进行向量化处理，唯一不同的是在对标签向量化时我们使用了one-hot编码方法，one-hot编码是分类数据广泛使用的一种格式，也叫分类编码（categorical encoding）。在这个问题中，标签的one-hot编码就是将每个标签表示为全零向量，只有标签索引对应的元素为1。

在代码中我们是自定义了一个to\_one\_hot()方法来实现one-hot编码，其实在Keras中已经有了内置的one-hot编码方法，我们可以使用下面的代码直接进行调用。

```python
from tensorflow.keras.utils import to_categorical
y_train = to_categorical(train_labels)
y_test = to_categorical(test_labels)
```

![Reuters 数据向量化后的特征与标签](keras-classical-neural-network-projects/image-15.webp)

---

### 2. 模型构建与验证

我们前面提到过，这个分类问题与IMDB分类问题类似，都是对简短的文本片段进行分类，但是略有不同的是，此时网络的输出要求是46个类别而不是之前的二分类，此时输出空间的维度就要大得多了。

对于前面我们使用的Dense层的堆叠，每一层只能访问上一层输出的信息，如果某一层丢失了与分类问题相关的一些信息时，这些信息是无法被找回的，这样就容易造成网络学习准确率不高的后果。如果此时我们仍然使用16维或32维的层训练网络，这样就容易导致信息瓶颈（维数太小导致信息丢失），所以在接下来的模型构建中我们将使用64维的层。损失函数我们选取适合这个问题的Categorical Crossentropy（分类交叉熵）。

我们在训练数据中留出1,000个样本作为验证集，训练20个epoch，每个batch的数量为512个样本。

```python
# Building model
model = keras.Sequential([
    layers.Dense(64, activation='relu'),
    layers.Dense(64, activation='relu'),
    layers.Dense(46, activation='softmax')
])
model.compile(optimizer='rmsprop',
              loss = 'categorical_crossentropy',
              metrics = ['accuracy'])
```

```python
# Validating model
x_val = x_train[:1000]
partial_x_train = x_train[1000:]
y_val = y_train[:1000]
partial_y_train = y_train[1000:]

history = model.fit(partial_x_train,
                    partial_y_train,
                    epochs=20,
                    batch_size=512,
                    validation_data=(x_val, y_val))
```

![Reuters 模型训练日志](keras-classical-neural-network-projects/image-16.webp)

接下来我们对训练过程中的损失和准确度进行可视化。

```python
# Visualizing the training & validation loss
loss = history.history['loss']
val_loss = history.history['val_loss']
epochs = range(1, len(loss) + 1)
plt.plot(epochs, loss, 'bo', label="Training Loss")
plt.plot(epochs, val_loss, 'b', label="Validation Loss")
plt.title("Training and Validation Loss")
plt.xlabel("Epochs")
plt.ylabel("Loss")
plt.legend()
plt.show()
```

```python
# Visualizing the training & validation accuracy
acc = history.history['accuracy']
val_acc = history.history['val_accuracy']
plt.plot(epochs, acc, 'bo', label="Training Accuracy")
plt.plot(epochs, val_acc, 'b', label="Validation Accuracy")
plt.title("Training & Validation Accuracy")
plt.xlabel("Epochs")
plt.ylabel("Accuracy")
plt.legend()
plt.show()
```

![Reuters 训练损失与验证损失曲线](keras-classical-neural-network-projects/image-17.webp)

![Reuters 训练准确率与验证准确率曲线](keras-classical-neural-network-projects/image-18.webp)

---

### 3. 结果预测与优化

现在我们可以通过predict()方法来得到模型对46个主题的概率预测分布，predictions中的每个元素都是长度为46的向量，向量的所有元素之和为1（概率之和为1），其中最大的元素就是模型预测的类别（也即概率最大的类别）。

```python
# Predict
predictions = model.predict(x_test)
```

![Reuters 多分类预测的形状与概率](keras-classical-neural-network-projects/image-19.webp)

观察损失图和准确度图不难看出模型在第10轮次左右之后出现了过拟合，我们可以通过减少训练轮次的方法来降低过拟合，或者通过更改网络层数、激活函数等方法来改变网络架构，具体实现思路与上一个问题的实现类似，这里我就不再赘述。

---

## 三、Boston房价预测问题

我们前面提到的两个问题都是分类问题，其目标是预测输入数据点所对应的单一离散的标签；另一种常见的机器学习问题就是我们常说的回归问题，它的目标是预测一个连续值而不是离散的标签，例如根据过去的气象数据预测未来的气温情况、根据往常的车流量数据预测未来的车流量情况等等。

> [!NOTE]
>
> 注意不要将回归问题与常见的Logistic回归算法混为一谈，Logistic回归不是回归算法，而是分类算法。

在这个问题中，我们已知20世纪70年代中期波士顿郊区的一些数据特征（如犯罪率、当地房产税率等13个特征），目标是预测波士顿郊区房屋价格的中位数（单位为千美元）。与前面两个问题不同的是，这个问题用到的[<strong><mark>数据集</mark></strong>](<https://www.tensorflow.org/api_docs/python/tf/keras/datasets/boston_housing>)包含的数据量较少，只有506条，分为404个训练样本和102个测试样本，输入数据的每个特征都具有不同的取值范围，有些特征取值范围为0-1，有些取值范围为1-12，有些取值范围为0-100等等。

![Boston 房价数据的特征样例](keras-classical-neural-network-projects/image-20.webp)

Numpy二进制数据集文件地址：[<strong><mark>https://storage.googleapis.com/tensorflow/tf-keras-datasets/boston\_housing.npz</mark></strong>](<https://storage.googleapis.com/tensorflow/tf-keras-datasets/boston_housing.npz>)

---

### 1. 数据加载与处理

由于数据集中的各项数据取值范围差异很大，如果我们直接将其输入至神经网络中的话，网络可能会自动适应这种取值范围不同的数据，但是学习过程会变得更加困难。对于这种情况，人们普遍采用的最佳方法是对数据集中的每个特征进行标准化处理，即对输入数据的每个特征列减去特征平均值再除以标准差，这样得到的特征平均值为0，标准差为1（标准正态分布），Python中的Numpy库能够很容易实现该功能。

这里需要注意的是用于测试数据标准化的均值和标准差都是在训练数据中计算得到的，在我们训练神经网络的过程中，不能使用在测试集数据上计算得到的任何结果（因为会降低模型的泛化能力），即使是像标准化这么简单的处理也不行。

```python
# Import the relevant libraries (install them by yourself in advance)
import numpy as np
import matplotlib.pyplot as plt
from tensorflow import keras
from tensorflow.keras.datasets import boston_housing
from tensorflow.keras import layers
from tensorflow.keras import optimizers
from tensorflow.keras import losses
from tensorflow.keras import metrics
```

```python
# Data overviewing and preparing
(train_data, train_targets), (test_data, test_targets) = boston_housing.load_data()
mean = train_data.mean(axis=0)
std = train_data.std(axis=0)
train_data -= mean
train_data /= std
test_data -= mean
test_data /= std
```

---

### 2. 模型构建与验证

```python
# Building model
def build_model():
    model = keras.Sequential([
        layers.Dense(64, activation='relu'),
        layers.Dense(64, activation='relu'),
        layers.Dense(1)
    ])
    model.compile(optimizer='rmsprop', loss='mse', metrics=['mae'])
    return model
```

在这里我们会发现网络的最后一层只有一个单元而没有激活函数，是一个线性层，这是标量回归（预测单一连续值的回归）的典型设置。如果我们添加激活函数将会限制网络的输出范围，这里我们设置成纯线性形式，网络可以学会预测任意范围内的值。

网络中使用的损失函数为MSE（mean squared error，均方误差），为预测值与目标值之差的平方，这是回归问题中常用的损失函数；使用的指标为MAE（mean absolute error，平均绝对误差），它是预测值与目标值之差的绝对值（例如如果我们这个问题的MAE=0.5，就代表模型预测的房价与实际房价平均相差500美元）。

```python
# Using the K-fold validation
k = 4
num_val_samples = len(train_data) // k
num_epochs = 100
all_scores = []
for i in range(k):
    print(f"Processing fold #{i}")
    val_data = train_data[i * num_val_samples: (i + 1) * num_val_samples]
    val_targets = train_targets[i * num_val_samples: (i + 1) * num_val_samples]

    partial_train_data = np.concatenate(
        [train_data[:i * num_val_samples],
         train_data[(i + 1) * num_val_samples:]],
         axis=0)

    partial_train_targets = np.concatenate(
        [train_targets[:i * num_val_samples],
         train_targets[(i + 1) * num_val_samples:]],
         axis=0)

    model = build_model()
    model.fit(partial_train_data, partial_train_targets,
              epochs=num_epochs, batch_size=16, verbose=0)
    val_mse, val_mae = model.evaluate(val_data, val_targets, verbose=0)
    all_scores.append(val_mae)
```

由于这个问题中我们的数据量很少导致验证集非常小，因此验证分数会有很大的波动（验证分数有很大的方差），此时就无法对模型进行可靠的评估。

在这种情况下，最佳做法是使用K折交叉验证方法，这种方法将可用数据划分为K个分区（K通常取4或5），实例化K个相同的模型，将每个模型在K-1个分区上训练并在剩下的一个分区上进行评估，模型的验证分数等于K个验证分数的平均值。

![3 折交叉验证示意图](keras-classical-neural-network-projects/image-21.webp "3折交叉验证示意图")

上述代码的运行结果如下，我们可以看到预测的房价与实际价格平均相差2300美元左右，考虑到房价实际的范围在10,000-50,000美元之间，这一差别还是不小的。

![Boston 房价模型的交叉验证结果](keras-classical-neural-network-projects/image-22.webp)

我们让训练时间更长一点，达到500个轮次，为了记录模型在每轮的表现，我们需要修改训练循环来保存每轮的验证分数记录以计算每个轮次中所有折MAE的平均值。

```python
# Increase the epochs to improve the model
num_epochs = 500
all_mae_histories = []
for i in range(k):
    print(f"Processing fold #{i}")
    val_data = train_data[i * num_val_samples: (i + 1) * num_val_samples]
    val_targets = train_targets[i * num_val_samples: (i + 1) * num_val_samples]
    partial_train_data = np.concatenate(
        [train_data[:i * num_val_samples],
         train_data[(i + 1) * num_val_samples:]],
        axis=0)
    partial_train_targets = np.concatenate(
        [train_targets[:i * num_val_samples],
         train_targets[(i + 1) * num_val_samples:]],
        axis=0)
    model = build_model()
    history = model.fit(partial_train_data, partial_train_targets,
                        validation_data=(val_data, val_targets),
                        epochs=num_epochs, batch_size=16, verbose=0)
    mae_history = history.history["val_mae"]
    all_mae_histories.append(mae_history)

average_mae_history = [
    np.mean([x[i] for x in all_mae_histories]) for i in range(num_epochs)
]
```

接下来我们通过绘图将其可视化：

```python
# Visualizing the validation MAE
truncated_mae_history = average_mae_history[20:] # 去掉前20个离群点使得图像更加直观
plt.plot(range(1, len(truncated_mae_history) + 1), truncated_mae_history)
plt.xlabel('Epochs')
plt.ylabel('Validation MAE')
plt.show()
```

![Boston 房价模型各轮次的验证误差曲线](keras-classical-neural-network-projects/image-23.webp)

可以看出，验证MAE在训练轮次达到170轮左右后不再降低，之后就开始出现过拟合。

---

### 3. 结果预测与优化

现在我们将训练轮数进行调整得到最终的模型，并用它来进行预测。

```python
# Retraining the final model
model = build_model()
model.fit(train_data, train_targets, epochs=170, batch_size=16, verbose=0)
test_mse_score, test_mae_score = model.evaluate(test_data, test_targets)
predictions = model.predict(test_data)

test_mae_score

predictions[0]
```

![Boston 房价模型的最终训练与评估结果](keras-classical-neural-network-projects/image-24.webp)

我们会发现此时还是相差2300美元左右，这说明此时通过调节训练轮数无法改善模型性能，就需要我们调节别的参数来改善模型，比如网络层数、激活函数等，这里不再举例说明，有兴趣的朋友可以自行尝试。

---

## 总结

至此，我们就全部处理完这三个不同的机器学习问题了，下面我们简单总结一下在这三个问题中学习到的要点：

- 在将原始数据输入至神经网络之前我们通常需要对其进行预处理操作；

- 如果数据特征具有不同的取值范围，我们需要对每个特征进行单独缩放；

- 随着训练的进行，神经网络最终会出现过拟合的情况，并且在未知数据上得到的结果更差；

- 如果训练数据不是很多，我们应该使用只有一到两个隐藏层的小型网络，这样可以避免严重的过拟合；

- 如果数据的维数较多，那么我们应该保证中间层不要过小以避免信息瓶颈问题；

- 回归问题使用的损失函数和评估指标都与分类问题不同；

- 如果要处理的数据很少，K折验证方法能够有助于我们可靠地评估模型。
